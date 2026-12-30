/* Bass accompaniment player. Score notes are newly composed practice lines. */
(() => {
  'use strict';
  let S = window.BASS_SCORE;
  if (!S) return;
  if(window.BassInstruments&&!S.physicalGuidance)window.BassInstruments.annotateScore(S,{preserveFingering:true});
  const $ = id => document.getElementById(id);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const esc = x => String(x).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const validLevel=value=>['starter','beginner','intermediate','advanced'].includes(value);
  const standardTunings={4:[28,33,38,43],5:[23,28,33,38,43],6:[23,28,33,38,43,48]};
  const pitchNames=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const stringNames=()=>S.tuning.map(m=>pitchNames[m%12]);
  const tuningNames=()=>S.tuning.map(m=>pitchNames[m%12]+(Math.floor(m/12)-1));
  const fingerNames=['개방현','검지','중지','약지','새끼손가락'];
  const rightHandNames={i:'검지로 뜯기',m:'중지로 뜯기',T:'엄지 슬랩',P:'검지로 팝'};
  const techniqueNames={finger:'핑거스타일',slap:'엄지 슬랩',pop:'팝',ghost:'뮤트음',slide:'슬라이드',hammer:'해머온',pull:'풀오프'};
  const techniqueSymbols={finger:'',slap:'T',pop:'P',ghost:'×',slide:'sl.',hammer:'h',pull:'p'};
  const fmt = s => `${Math.floor(Math.max(0,s)/60)}:${String(Math.floor(Math.max(0,s)%60)).padStart(2,'0')}`;
  let meter=S.meter||[4,4],beatUnit=4/meter[1],beatsPerBar=meter[0]*beatUnit;
  let beatSec = 60 / S.bpm;
  let scoreEnd = S.firstDownbeat + S.measures.length * beatsPerBar * beatSec;
  const startOf = n => S.firstDownbeat + (n - 1) * beatsPerBar * beatSec;
  const atBar = t => clamp(Math.floor((t-S.firstDownbeat)/(beatSec*beatsPerBar)+1e-9)+1,1,S.measures.length);
  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem('sanpo-bass-preferences-v1') || '{}'); } catch (_) {}
  const savedNumber=(value,fallback,min,max)=>Number.isFinite(Number(value))&&value!==null?clamp(Number(value),min,max):fallback;
  const offsets={youtube:savedNumber(prefs.offsets?.youtube,0,-30,30),local:savedNumber(prefs.offsets?.local,0,-30,30)};
  const state = {level: validLevel(prefs.level) ? prefs.level : 'beginner', tempo: clamp(Number(prefs.tempo)||S.bpm,40,240),
    pos: S.firstDownbeat, playing:false, source:'synth', offset:0, loop:false, loopStart:Math.min(5,S.measures.length), loopEnd:Math.min(8,S.measures.length),
    countIn:true, bass:true, metronome:true, autoScroll:true, followPaused:false, showFingering:prefs.showFingering!==false, zoom:1, phase:'paused', view:'cards',
    songVolume:savedNumber(prefs.songVolume,60,0,100),guideVolume:savedNumber(prefs.guideVolume,80,0,100),clickVolume:savedNumber(prefs.clickVolume,35,0,100)};
  // The sticky transport and full mixer share one setting and one audio route.
  const volumeControls={songVolume:['songVolume','barSongVolume'],guideVolume:['guideVolume','barGuideVolume'],clickVolume:['clickVolume','barClickVolume']};
  let ctx, master, runBus, guideBus, clickBus, countInBus, localSongGain, localMediaSource, timer, anchorAudio=0, anchorSong=0, scheduledUntil=0, synthScheduledUntilAudio=0, runGeneration=0;
  let events=[], soundingEvents=[], clickEvents=[], currentBar=-1, currentNote='', scrollBar=-1, toastTimer;
  let youtube=null, ytReady=false, ytPromise=null, ytError=false, sourceStarting=false;
  let externalTarget=0, externalDeadline=0, externalRequest=0, playRequest=0, playPending=false, ytRateRequest=null;
  let ytLoadGeneration=0,ytLoadTimer=null,ytLoadReject=null,ytScript=null,sourceRequest=0;
  let mediaWaiting=false,lastExternalTime=null,lastExternalAdvance=0;
  let localURL=null,localFile=null;
  let inputCaptureActive=false;
  const practiceState=()=>({...state,currentBar:atBar(state.pos),totalBars:S.measures.length,inputCaptureActive});
  function notifyPracticeState() {
    if(typeof CustomEvent==='function')window.dispatchEvent?.(new CustomEvent('bass-practice-state',{detail:practiceState()}));
  }
  const isInteractiveTarget=target=>target?.isContentEditable||target?.closest?.('input, select, textarea, button, a, audio, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="textbox"], [role="slider"], [role="combobox"]');
  const isScrollControlTarget=target=>target?.isContentEditable||target?.closest?.('input, select, textarea, audio, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="slider"], [role="combobox"]');
  const youtubeStart=()=>Number.isFinite(S.youtubeStart)?S.youtubeStart:0;
  const youtubeTime=position=>Math.max(0,position+youtubeStart()+state.offset);
  const youtubeScoreTime=()=>youtube.getCurrentTime()-youtubeStart()-state.offset;
  const localAudio = document.createElement('audio');
  localAudio.controls=true; localAudio.preload='metadata'; localAudio.id='localAudioPlayer';
  localAudio.style.cssText='width:100%;margin-top:12px';
  $('localAudioWrap')?.appendChild(localAudio);

  function savePrefs() {
    try { localStorage.setItem('sanpo-bass-preferences-v1', JSON.stringify({level:state.level,tempo:state.tempo,songVolume:state.songVolume,guideVolume:state.guideVolume,clickVolume:state.clickVolume,showFingering:state.showFingering,offsets})); } catch (_) {}
  }
  function mixStatus(message,kind='idle') {
    const el=$('mixStatus');if(!el)return;
    if(el.textContent!==message)el.textContent=message;
    el.dataset.state=kind;
  }
  function updateSongButton() {
    const btn=$('songPlayBtn');if(!btn)return;
    const active=state.playing&&state.source!=='synth';
    btn.textContent=active?'함께 듣기 일시정지':state.source==='local'||(!S.videoId&&localURL)?'내 음원 + 베이스 재생':S.videoId?'원곡 + 베이스 재생':'내 음원 연결하기';
    btn.classList.toggle('is-playing',active);
    btn.setAttribute('aria-pressed',String(active));
  }
  function readyMixStatus() {
    if(inputCaptureActive){mixStatus('유튜브 소리를 받는 동안 연습 재생은 잠시 멈춰 있어요.','paused');return;}
    if(state.source==='synth')mixStatus(localURL?'베이스 가이드만 선택했어요. 함께 재생 버튼으로 연결한 음원을 들을 수 있어요.':S.videoId?'베이스 가이드만 선택했어요. 원곡 + 베이스 재생을 누르면 노래와 함께 들을 수 있어요.':'베이스 가이드만 선택했어요. 내 음원을 연결하면 노래와 함께 연습할 수 있어요.');
    else if(state.source==='local')mixStatus(localURL?'내 음원과 베이스 가이드가 준비됐어요. 함께 재생해 보세요.':'기기에 있는 음원 파일을 선택해 주세요.');
    else if(ytReady)mixStatus('원곡과 베이스 가이드가 준비됐어요. 함께 재생해 보세요.');
  }
  function setGain(node,value) {
    if(!node||!ctx)return;
    node.gain.cancelScheduledValues(ctx.currentTime);
    node.gain.setTargetAtTime(value,ctx.currentTime,.012);
  }
  function applyMix() {
    setGain(guideBus,state.bass?state.guideVolume/100:0);
    setGain(clickBus,state.metronome?state.clickVolume/100:0);
    setGain(countInBus,state.clickVolume/100);
    if(localSongGain)setGain(localSongGain,state.songVolume/100);
    else localAudio.volume=state.songVolume/100;
    if(ytReady){youtube.setVolume(state.songVolume);if(state.songVolume>0)youtube.unMute();else youtube.mute();}
    for(const [key,ids] of Object.entries(volumeControls))for(const id of ids){
      if($(id))$(id).value=state[key];
      if($(id+'Value'))$(id+'Value').textContent=`${state[key]}%`;
      if(key==='songVolume'&&$(id))$(id).disabled=state.source==='synth';
    }
  }
  function updateOffset(value,{preserveInput=false}={}) {
    if(state.source==='synth')return;
    // Number inputs can briefly contain an unfinished sign or decimal while typing.
    // Keep that edit buffer intact, but expose each complete value to save/playback.
    if(preserveInput&&(String(value).trim()===''||!Number.isFinite(Number(value))))return;
    state.offset=Math.round(clamp(Number(value)||0,-30,30)*100)/100;
    offsets[state.source]=state.offset;
    if(!preserveInput)$('audioOffset').value=state.offset;
    savePrefs();
    seek(state.pos);
  }
  function toast(msg) {
    const el=$('toast'); if(!el)return;
    el.textContent=msg; el.classList.add('is-visible'); el.hidden=false;
    clearTimeout(toastTimer); toastTimer=setTimeout(()=>{el.classList.remove('is-visible');el.hidden=true;},4200);
  }
  function isSampleScore() {
    return S.kind==='original_practice_accompaniment_not_recorded_bass_transcription'&&S.videoId==='ctAMLdnQUfI'&&S.title==='산책의 방해';
  }
  function updateSongMetadata() {
    const set=(id,value)=>{if($(id))$(id).textContent=value;};
    const sample=isSampleScore();
    const separation=S.provenance?.source?.separation;
    const notice=separation?S.provenance.precision:typeof S.provenance?.sessionNote==='string'?S.provenance.sessionNote.slice(0,450).replace(/\d현 표준 튜닝/,S.tuning.length+'현 표준 튜닝'):sample?'코드 진행을 바탕으로 새로 쓴 연습용 베이스 반주입니다. 원곡 베이스의 완전 채보가 아닙니다.':'음원의 낮은 음역을 추정한 자동 타브 초안입니다. 원곡과 비교해 음높이·박자·운지를 확인하고 수정해 주세요.';
    set('songTitle',S.title);set('songOriginalTitle',S.originalTitle||'');set('songArtist',S.artist||'내 음원');
    if($('songArtistSeparator'))$('songArtistSeparator').hidden=!S.originalTitle;
    if($('songArtist'))$('songArtist').lang=sample?'ja':'ko';
    set('songMeter',`${meter[0]}/${meter[1]}`);set('songBpm',S.bpm);
    set('songStringCount',S.tuning.length);
    set('tuningCaption',`${S.tuning.length}현 베이스 · 표준 튜닝 ${stringNames().join('–')}`);
    if($('tuningDiagram')){
      $('tuningDiagram').innerHTML=stringNames().map((name,i)=>`<span>${name}<small>${S.tuning.length-i}번 줄</small></span>`).join('');
      $('tuningDiagram').setAttribute('aria-label',`${S.tuning.length}현 표준 튜닝 ${tuningNames().join(' ')}`);
    }
    set('songKind',separation==='browser-ai'?'AI 베이스 분리 채보':separation==='paired-stem'?'베이스 파일 채보':S.provenance?.sessionKind?String(S.provenance.sessionKind).slice(0,75):sample?'곡에 맞춘 연습용 편곡':'음원에서 만든 자동 타브 초안');
    set('scoreProvenance',notice);set('scoreComposer',S.provenance?.sessionKind?'원곡 대조용 초안':sample?'作曲 · いよわ':'자동 저음 분석 · 확인 후 연주');
    set('printMeta',`${S.title}${S.artist?' / '+S.artist:''}\n${S.tuning.length}현 베이스 ${tuningNames().join('–')} · ${meter[0]}/${meter[1]} · ♩ = ${S.bpm} · ${S.measures.length}마디\n${notice}\n운지·연주법 표시는 연습을 위한 제안입니다.`);
    set('currentTechniqueHint','왼손·오른손 표시는 연습을 위한 제안이며, 원곡 연주 기법을 자동 판별한 결과는 아니에요.');
    set('introRestHint',sample?'처음 네 마디는 베이스가 쉽니다.':'확신하기 어려운 구간은 쉼표로 남아 있을 수 있어요.');
    if($('sourceDetails'))$('sourceDetails').hidden=!sample;
    document.body.dataset.scoreKind=sample?'example':'generated';
    document.title=`${S.title} · 베이스 연습실`;
    const videoOption=$('sourceMode')?.querySelector('option[value="youtube"]');
    if(videoOption)videoOption.disabled=!S.videoId;
    const videoLink=$('youtubeWrap')?.querySelector('a[href]');
    if(videoLink){videoLink.href=S.videoId?`https://www.youtube.com/watch?v=${S.videoId}${youtubeStart()>0?`&t=${Math.floor(youtubeStart())}`:''}`:'';videoLink.hidden=!S.videoId;}
  }
  function validateScore(input) {
    const fail=message=>{throw new Error(`악보를 불러올 수 없어요: ${message}`);};
    if(!input||typeof input!=='object'||Array.isArray(input))fail('올바른 악보 파일이 아니에요.');
    if(!Number.isFinite(input.bpm)||input.bpm<40||input.bpm>240)fail('기준 BPM은 40–240이어야 해요.');
    const time=input.meter||[4,4];
    if(!Array.isArray(time)||time.length!==2||!Number.isInteger(time[0])||time[0]<2||time[0]>7||![4,8].includes(time[1]))fail('지원하는 박자는 분자가 2–7이고 분모가 4 또는 8인 박자예요.');
    const barBeats=time[0]*4/time[1];
    if(!Number.isFinite(input.firstDownbeat)||input.firstDownbeat<0||input.firstDownbeat>3600)fail('첫 마디의 시작 시간이 올바르지 않아요.');
    if(input.youtubeStart!==undefined&&(!Number.isFinite(input.youtubeStart)||input.youtubeStart<0||input.youtubeStart>86400))fail('유튜브 구간 시작은 0–86400초 사이의 숫자여야 해요.');
    if(!Array.isArray(input.measures)||!input.measures.length||input.measures.length>500)fail('1–500마디의 악보를 선택해 주세요.');
    const stringCount=input.stringCount??input.tuning?.length??4,expected=standardTunings[stringCount],levels=['beginner','intermediate','advanced'];
    if(!expected||!Number.isInteger(stringCount))fail('현 수는 4·5·6현 중에서 선택해 주세요.');
    if(input.tuning&&(!Array.isArray(input.tuning)||input.tuning.length!==stringCount||input.tuning.some((v,i)=>v!==expected[i])))fail('선택한 현 수에 맞는 4·5·6현 표준 튜닝 악보만 지원해요.');
    const tuning=expected.slice();
    const clean=(value,max,fallback='')=>typeof value==='string'?value.slice(0,max):fallback;
    const result={title:clean(input.title,80,'내 곡')||'내 곡',originalTitle:clean(input.originalTitle,80),artist:clean(input.artist,80),
      videoId:typeof input.videoId==='string'&&/^[A-Za-z0-9_-]{11}$/.test(input.videoId)?input.videoId:null,
      youtubeStart:input.youtubeStart??0,
      bpm:input.bpm,firstDownbeat:input.firstDownbeat,meter:[...time],tuning,stringCount,maxFrets:24,
      playStyle:input.playStyle==='slap'?'slap':'fingerstyle',handSpan:input.handSpan==='standard'?'standard':'compact',
      kind:input.kind==='original_practice_accompaniment_not_recorded_bass_transcription'?input.kind:'automatic_low_register_draft',
      referenceDuration:Number.isFinite(input.referenceDuration)&&input.referenceDuration>=0?Math.min(input.referenceDuration,7200):input.firstDownbeat+input.measures.length*barBeats*60/input.bpm,
      levels:{},measures:[],sections:[]};
    for(let index=0;index<input.measures.length;index++){
      const raw=input.measures[index];
      if(!raw||typeof raw!=='object')fail(`${index+1}마디 데이터가 없어요.`);
      const measure={index:index+1,chords:[],notes:{}};
      if(raw.tip)measure.tip=clean(raw.tip,400);
      if(raw.hold)measure.hold=true;
      if(raw.chords!==undefined&&!Array.isArray(raw.chords))fail(`${index+1}마디의 코드 형식이 잘못됐어요.`);
      if((raw.chords||[]).length>32)fail(`${index+1}마디의 코드가 너무 많아요.`);
      for(const chord of raw.chords||[]){
        if(!chord||!Number.isFinite(chord.beat)||!Number.isFinite(chord.duration)||chord.beat<0||chord.duration<=0||chord.beat+chord.duration>barBeats+.00001)fail(`${index+1}마디의 코드 위치가 잘못됐어요.`);
        measure.chords.push({beat:chord.beat,duration:chord.duration,symbol:clean(chord.symbol,40)});
      }
      for(const level of levels){
        const notes=raw.notes?.[level];
        if(!Array.isArray(notes)||!notes.length||notes.length>64)fail(`${index+1}마디 ${level}의 음표 수가 올바르지 않아요.`);
        let cursor=0;
        measure.notes[level]=notes.map(n=>{
          if(!n||!['note','rest','ghost'].includes(n.type)||!Number.isFinite(n.beat)||!Number.isFinite(n.duration)||n.duration<.25-1e-8||Math.abs(n.beat-cursor)>1e-5||n.beat+n.duration>barBeats+1e-5)fail(`${index+1}마디의 리듬이 겹치거나 박자 수가 맞지 않아요.`);
          cursor=n.beat+n.duration;
          const note={beat:n.beat,duration:n.duration,type:n.type};
          if(n.type!=='rest'){
            if(!Number.isInteger(n.string)||n.string<0||n.string>=stringCount||!Number.isInteger(n.fret)||n.fret<0||n.fret>24||!Number.isInteger(n.midi)||n.midi!==tuning[n.string]+n.fret)fail(`${index+1}마디의 줄·프렛·음높이가 일치하지 않아요.`);
            Object.assign(note,{string:n.string,fret:n.fret,midi:n.midi,velocity:Number.isFinite(n.velocity)?clamp(n.velocity,0,1):.72,name:clean(n.name,20)});
            if(n.technique){if(!Object.hasOwn(techniqueNames,n.technique))fail(`${index+1}마디의 연주법 표기가 올바르지 않아요.`);note.technique=n.technique;}
            if(['manual','suggested'].includes(n.techniqueSource))note.techniqueSource=n.techniqueSource;
            if(n.leftFinger!==undefined){if(!Number.isInteger(n.leftFinger)||n.leftFinger<0||n.leftFinger>4||(n.type==='note'&&((n.leftFinger===0)!==(n.fret===0))))fail(`${index+1}마디의 왼손 번호가 올바르지 않아요. 개방현은 0, 누르는 음은 1–4를 사용해 주세요.`);note.leftFinger=n.leftFinger;}
            if(n.handPosition!==undefined){if(!Number.isInteger(n.handPosition)||n.handPosition<0||n.handPosition>24)fail(`${index+1}마디의 손 위치가 올바르지 않아요.`);note.handPosition=n.handPosition;}
            if(n.rightHand!==undefined){if(!Object.hasOwn(rightHandNames,n.rightHand))fail(`${index+1}마디의 오른손 표기가 올바르지 않아요.`);note.rightHand=n.rightHand;}
            if(n.shift)note.shift=true;
            if(Array.isArray(n.playabilityWarnings))note.playabilityWarnings=n.playabilityWarnings.slice(0,4).map(v=>clean(v,180)).filter(Boolean);
          }
          if(Number.isFinite(n.confidence))note.confidence=clamp(n.confidence,0,1);
          if(n.edited)note.edited=true;
          if(n.tuplet===3&&[1/3,2/3].some(d=>Math.abs(d-n.duration)<1e-6))note.tuplet=3;
          if(n.reviewed===true)note.reviewed=true;
          if(Number.isFinite(n.sourceStart)&&n.sourceStart>=0&&n.sourceStart<=7200)note.sourceStart=n.sourceStart;
          if(['pitch_disagreement','weak_attack','grid_shift'].includes(n.reviewReason))note.reviewReason=n.reviewReason;
          if(n.tieFromPrevious)note.tieFromPrevious=true;
          if(n.tieToNext)note.tieToNext=true;
          return note;
        });
        if(Math.abs(cursor-barBeats)>1e-5)fail(`${index+1}마디의 길이가 ${time[0]}/${time[1]} 박자와 맞지 않아요.`);
      }
      result.measures.push(measure);
    }
    const sections=input.sections;
    if(sections!==undefined&&!Array.isArray(sections))fail('구간 목록 형식이 잘못됐어요.');
    let next=1;
    for(const [i,s] of (sections?.length?sections:[{startBar:1,endBar:result.measures.length,label:'전체 곡',tip:''}]).entries()){
      if(!s||!Number.isInteger(s.startBar)||!Number.isInteger(s.endBar)||s.startBar!==next||s.endBar<s.startBar||s.endBar>result.measures.length)fail('구간들이 첫 마디부터 마지막 마디까지 순서대로 이어져야 해요.');
      result.sections.push({id:`part-${i+1}`,startBar:s.startBar,endBar:s.endBar,label:clean(s.label,80,`구간 ${i+1}`),tip:clean(s.tip,400)});
      next=s.endBar+1;
    }
    if(next!==result.measures.length+1)fail('구간 목록에 마지막 마디까지 포함해 주세요.');
    for(const [i,level] of levels.entries()){
      const allNotes=result.measures.flatMap(m=>m.notes[level]);
      const validTies=allNotes.map((note,index)=>{
        const next=allNotes[index+1];
        return Boolean(note.type==='note'&&next?.type==='note'&&note.tieToNext&&next.tieFromPrevious&&note.midi===next.midi&&note.string===next.string&&note.fret===next.fret);
      });
      allNotes.forEach((note,index)=>{if(!validTies[index])delete note.tieToNext;if(!validTies[index-1])delete note.tieFromPrevious;});
      const raw=input.levels?.[level]||{},notes=result.measures.flatMap(m=>m.notes[level]).filter(n=>n.type!=='rest'),frets=notes.map(n=>n.fret);
      result.levels[level]={title:clean(raw.title,80,['초급 · 기본음 중심','중급 · 8분음표 중심','상급 · 세부 리듬'][i]),description:clean(raw.description,400,'자동 초안의 음높이와 리듬을 원곡과 비교해 확인하세요.'),
        facts:Array.isArray(raw.facts)?raw.facts.slice(0,10).map(v=>clean(v,80)).filter(Boolean):[`${notes.length}개 연주음`],goal:clean(raw.goal,400,'느린 속도로 한 구간씩 확인하며 연습하세요.'),
        noteCount:notes.length,fretRange:frets.length?[Math.min(...frets),Math.max(...frets)]:[0,0]};
      if(raw.physicalMetrics&&typeof raw.physicalMetrics==='object'){
        result.levels[level].physicalMetrics={};
        for(const key of ['maxHandShift','maxStringSkip','shifts','fastTransitions','notes','attacks','practiceBpm','maxFretSpan','maxFretJump'])if(Number.isFinite(raw.physicalMetrics[key]))result.levels[level].physicalMetrics[key]=clamp(raw.physicalMetrics[key],0,100000);
      }
      if(Array.isArray(raw.physicalTips))result.levels[level].physicalTips=raw.physicalTips.slice(0,6).map(v=>clean(v,240)).filter(Boolean);
    }
    // Analysis notes are plain data; no imported HTML, scripts or media URL is used.
    if(input.analysis&&typeof input.analysis==='object')try{result.analysis=JSON.parse(JSON.stringify(input.analysis));}catch(_){}
    if(input.provenance&&typeof input.provenance==='object')try{result.provenance=JSON.parse(JSON.stringify(input.provenance));}catch(_){}
    if(input.physicalGuidance&&typeof input.physicalGuidance==='object')try{result.physicalGuidance=JSON.parse(JSON.stringify(input.physicalGuidance));}catch(_){}
    deriveStarter(result,barBeats);
    return result;
  }
  // 입문: always rebuilt from 초급 — one held root per half bar (per bar in odd meters), open strings when possible
  function deriveStarter(score,barBeats){
    const half=score.meter[0]%2===0?barBeats/2:barBeats;
    const names=['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
    for(const m of score.measures){
      const src=m.notes.beginner.filter(n=>n.type==='note');
      const out=[];
      for(let t=0;t<barBeats-1e-6;t+=half){
        const end=t+half;let best=null,bw=-1;
        for(const n of src){
          const o=Math.max(t,n.beat),e=Math.min(end,n.beat+n.duration);
          if(e<=o)continue;
          const w=(e-o)+(Math.abs(n.beat-t)<1e-6?half:0)+(n.tieFromPrevious&&n.beat<=t+1e-6?half*.5:0)+(60-n.midi)/120;
          if(w>bw){bw=w;best=n;}
        }
        if(!best){out.push({beat:t,duration:half,type:'rest'});continue;}
        let string=best.string,fret=best.fret;
        const open=score.tuning.indexOf(best.midi);if(open>=0){string=open;fret=0;}
        const prev=out[out.length-1];
        if(prev&&prev.type==='note'&&prev.midi===best.midi){prev.duration+=half;continue;}
        out.push({beat:t,duration:half,type:'note',string,fret,midi:best.midi,velocity:.72,name:names[best.midi%12]+(Math.floor(best.midi/12)-1)});
      }
      m.notes.starter=out;
    }
    const notes=score.measures.flatMap(m=>m.notes.starter).filter(n=>n.type!=='rest'),frets=notes.map(n=>n.fret);
    const levels={starter:{title:'입문 · 근음 길게',description:'초급 악보에서 반 마디마다 근음 하나만 골라 길게 쳐요. 초급을 고치면 입문도 따라 바뀌어요.',facts:[`${notes.length}개 연주음`,'반 마디 단위'],goal:'원곡과 같이 들으며 코드가 바뀌는 곳만 맞춰 보세요.',noteCount:notes.length,fretRange:frets.length?[Math.min(...frets),Math.max(...frets)]:[0,0]}};
    score.levels=Object.assign(levels,score.levels);
  }
  function attachLocalAudio(file) {
    if(localURL)URL.revokeObjectURL(localURL);
    localURL=URL.createObjectURL(file);localFile=file;localAudio.src=localURL;localAudio.playbackRate=state.tempo/S.bpm;
    localAudio.muted=false;mediaWaiting=false;
    $('localAudioStatus').textContent=`${file.name||'연결한 음원'} · 이 기기에서만 재생`;
  }
  function getPlaybackSettings(){
    return {source:state.source,offsets:{youtube:offsets.youtube,local:offsets.local},tempo:state.tempo,level:state.level};
  }
  function validatePlaybackSettings(value){
    if(value===undefined||value===null)return null;
    const fail=message=>{throw new Error(`저장한 재생 설정을 불러올 수 없어요: ${message}`);};
    if(typeof value!=='object'||Array.isArray(value))fail('재생 설정의 형식을 확인해 주세요.');
    if(!['synth','local','youtube'].includes(value.source))fail('재생 소스가 올바르지 않아요.');
    if(!validLevel(value.level))fail('난이도가 올바르지 않아요.');
    if(!Number.isFinite(value.tempo)||value.tempo<40||value.tempo>240)fail('연습 BPM은 40–240이어야 해요.');
    if(!value.offsets||typeof value.offsets!=='object'||Array.isArray(value.offsets))fail('음원별 시작 위치 보정이 없어요.');
    for(const key of ['youtube','local'])if(!Number.isFinite(value.offsets[key])||value.offsets[key]<-30||value.offsets[key]>30)fail('시작 위치 보정은 −30초에서 30초 사이여야 해요.');
    return {source:value.source,level:value.level,tempo:value.tempo,offsets:{youtube:Math.round(value.offsets.youtube*100)/100,local:Math.round(value.offsets.local*100)/100}};
  }
  let loopProject=null;
  async function loadScore(input,options={}) {
    const next=validateScore(input),playback=validatePlaybackSettings(options.playback);
    const keepMedia=options.keepAudio===true&&!options.audioFile,previousSource=state.source,previousOffsets={...offsets};
    sourceRequest++;pause();resetYouTube();state.source='synth';
    if(!keepMedia){
      if(localURL)URL.revokeObjectURL(localURL);localURL=null;localFile=null;
      localAudio.removeAttribute('src');localAudio.load?.();
      $('localAudioInput').value='';$('localAudioStatus').textContent='현재 악보와 같은 곡의 음원 파일을 선택해 주세요.';
    }
    if(!keepMedia)loopProject=options.loopProject||null;
    S=next;meter=S.meter;beatUnit=4/meter[1];beatsPerBar=meter[0]*beatUnit;
    beatSec=60/S.bpm;scoreEnd=S.firstDownbeat+S.measures.length*beatsPerBar*beatSec;
    state.level=validLevel(options.level)?options.level:playback?.level||(validLevel(state.level)?state.level:'beginner');
    state.pos=S.firstDownbeat;state.tempo=playback?.tempo??S.bpm;state.loop=false;state.loopStart=1;state.loopEnd=Math.min(4,S.measures.length);state.view='cards';state.followPaused=false;
    state.offset=0;offsets.youtube=playback?playback.offsets.youtube:keepMedia?previousOffsets.youtube:0;offsets.local=playback?playback.offsets.local:keepMedia?previousOffsets.local:0;mediaWaiting=false;lastExternalTime=null;
    currentBar=-1;currentNote='';scrollBar=-1;
    $('progressRange').min=S.firstDownbeat;$('progressRange').max=scoreEnd-.001;$('progressRange').step=.01;
    if(options.audioFile)attachLocalAudio(options.audioFile);
    if(localURL)localAudio.playbackRate=state.tempo/S.bpm;
    updateSongMetadata();renderNav();renderScore();updateTempo();
    let target=playback?.source||options.source||(keepMedia?previousSource:localURL?'local':'synth');
    if(playback&&((target==='local'&&!localURL)||(target==='youtube'&&!S.videoId)))target='synth';
    await switchSource(target==='youtube'&&!S.videoId?'synth':target);
    if(typeof CustomEvent==='function')window.dispatchEvent?.(new CustomEvent('bass-score-loaded',{detail:{title:S.title,measures:S.measures.length}}));
    return S;
  }
  function levelNotes(m) { return m.notes[state.level]; }
  function getSection(n) { return S.sections.find(s=>n>=s.startBar&&n<=s.endBar)||S.sections[0]; }
  function rebuildEvents() {
    events=[]; clickEvents=[];
    S.measures.forEach(m=>{
      levelNotes(m).forEach((n,i)=>{if(n.type!=='rest')events.push({...n,id:`note-${m.index}-${i}`,bar:m.index,time:startOf(m.index)+n.beat*beatSec,endTime:startOf(m.index)+(n.beat+n.duration)*beatSec});});
      for(let b=0;b<meter[0];b++)clickEvents.push({time:startOf(m.index)+b*beatUnit*beatSec,accent:b===0});
    });
    soundingEvents=[];
    for(const note of events){
      const previous=soundingEvents[soundingEvents.length-1];
      if(previous&&previous.type==='note'&&note.type==='note'&&previous.tieToNext&&note.tieFromPrevious&&previous.midi===note.midi&&Math.abs(previous.endTime-note.time)<1e-6){
        previous.endTime=note.endTime;previous.duration=(previous.endTime-previous.time)/beatSec;previous.tieToNext=note.tieToNext;
      }else soundingEvents.push({...note});
    }
  }
  function rhythm(n,x,y=205) {
    const d=n.tuplet===3?n.duration*1.5:n.duration;
    const triplet=n.tuplet===3?`<text x="${x}" y="${y+14}" font-size="13" text-anchor="middle" fill="#53405c">3</text>`:'';
    if(n.type==='rest') return triplet+ `<text x="${x}" y="${y}" class="tab-rest" text-anchor="middle">쉼</text>`;
    const hollow=d>=2, stem=d<4;
    let out=triplet+`<ellipse cx="${x}" cy="${y}" rx="5.5" ry="3.7" transform="rotate(-20 ${x} ${y})" fill="${hollow?'#fffef8':'#283128'}" stroke="#283128" stroke-width="1.5"/>`;
    if(stem)out+=`<path d="M ${x+5} ${y-1} V ${y-25}" stroke="#283128" stroke-width="1.4"/>`;
    const dotted=[.375,.75,1.5,3].some(v=>Math.abs(v-d)<.01);
    const base=dotted?d/1.5:d;
    const flags=base<1?(base<=.25?2:1):0;
    for(let f=0;f<flags;f++)out+=`<path d="M ${x+5} ${y-25+f*7} q 13 5 6 15" fill="none" stroke="#283128" stroke-width="1.7"/>`;
    if(dotted)out+=`<circle cx="${x+11}" cy="${y-1}" r="1.7" fill="#283128"/>`;
    return out;
  }
  function needsPitchReview(note,score=S) {
    const threshold=score.provenance?.sessionKind ? .82 : .92;
    return note.type==='note'&&!note.edited&&!note.reviewed&&!note.tieFromPrevious&&
      (Boolean(note.reviewReason)||Number.isFinite(note.confidence)&&note.confidence<threshold);
  }
  function svgMeasure(m) {
    const left=56,width=600,count=S.tuning.length,names=stringNames(),top=70,bottom=top+(count-1)*28;
    const ys=Array.from({length:count},(_,i)=>bottom-i*28),notes=levelNotes(m);
    const guides=state.showFingering&&notes.some(n=>n.leftFinger!==undefined||n.rightHand);
    const minimumStep=notes.length>1?Math.min(...notes.slice(1).map((n,i)=>(n.beat-notes[i].beat)*width/beatsPerBar)):width;
    const rhythmY=bottom+51,height=bottom+(guides?114:68);
    let a=`<svg viewBox="0 0 680 ${height}" role="img" aria-label="${m.index}마디 ${esc(notes.filter(n=>n.type!=='rest').map(n=>n.type==='ghost'?'뮤트음':`${names[n.string]}줄 ${n.fret}프렛${guides&&n.leftFinger!==undefined?' 왼손 '+fingerNames[n.leftFinger]:''}${guides&&n.rightHand?' 오른손 '+rightHandNames[n.rightHand]:''}`).join(', ')||`${meter[0]}박 쉼`)}">`;
    for(let i=0;i<meter[0]*2;i++) {
      const x=left+i*width/(meter[0]*2);
      a+=`<line x1="${x}" y1="52" x2="${x}" y2="${bottom+11}" class="${i%2?'tab-subdivision':'tab-grid'}"/><text x="${x}" y="37" class="${i%2?'tab-and':'tab-beat'}" text-anchor="middle">${i%2?'&amp;':i/2+1}</text>`;
    }
    for(let string=0;string<count;string++)a+=`<line data-tab-string="${string}" x1="${left-12}" y1="${ys[string]}" x2="${left+width}" y2="${ys[string]}" class="tab-line"/><text x="23" y="${ys[string]+5}" class="tab-string" text-anchor="middle">${names[string]}</text>`;
    a+=`<line x1="${left-12}" y1="${top}" x2="${left-12}" y2="${bottom}" class="tab-line"/><line x1="656" y1="${top}" x2="656" y2="${bottom}" class="tab-line"/>`;
    if(notes.length===1&&notes[0].type==='rest'&&Math.abs(notes[0].duration-beatsPerBar)<.001) {
      const center=(top+bottom)/2;
      a+=`<rect x="290" y="${center-31}" width="120" height="60" fill="#fffef8"/><path d="M310 ${center-12} V${center+8} M310 ${center-2} H390 M390 ${center-12} V${center+8}" stroke="#899281" stroke-width="5"/><text x="350" y="${center+32}" text-anchor="middle" class="tab-rest">${meter[0]}박 쉼</text>`;
    } else notes.forEach((n,i)=>{
      const x=left+n.beat/beatsPerBar*width,y=ys[n.string??0];
      if(n.type==='rest'){a+=rhythm(n,x,rhythmY);return;}
      const end=Math.min(653,x+n.duration/beatsPerBar*width-8);
      a+=`<g class="note-group" data-review="${needsPitchReview(n)}" data-note-index="${i}" id="note-${m.index}-${i}" data-midi="${n.midi??''}">`;
      if(end>x+16)a+=`<line x1="${x+12}" y1="${y+9}" x2="${end}" y2="${y+9}" class="tab-duration"/>`;
      const noteWidth=Math.min(n.fret>=10?44:32,minimumStep-3),fretFont=Math.min(32,(minimumStep-7)/(n.fret>=10?1.15:.62));
      a+=`<rect class="note-bg" x="${x-noteWidth/2}" y="${y-18}" width="${noteWidth}" height="36" rx="6" fill="#fffef8"/><text x="${x}" y="${y+7}" class="tab-fret" style="font-size:${fretFont}px" text-anchor="middle">${n.type==='ghost'?'×':n.fret}</text>`;
      const symbol=techniqueSymbols[n.technique]||'';
      if(symbol&&!guides)a+=`<text x="${x+18}" y="${y-14}" class="tab-technique">${symbol}</text>`;
      a+=rhythm(n,x,rhythmY);
      if(guides){
        if(n.leftFinger!==undefined)a+=`<text data-left-finger="${n.leftFinger}" x="${x}" y="${bottom+81}" text-anchor="middle" fill="#3a4633" font-size="15">${n.leftFinger}${n.shift?'↗':''}</text>`;
        if(n.rightHand||symbol)a+=`<text data-right-hand="${n.rightHand||''}" x="${x}" y="${bottom+101}" text-anchor="middle" fill="#3a4633" font-size="15">${esc(n.rightHand||symbol)}</text>`;
      }
      a+='</g>';
    });
    if(guides)a+=`<text x="22" y="${bottom+81}" text-anchor="middle" fill="#64725c" font-size="12">LH</text><text x="22" y="${bottom+101}" text-anchor="middle" fill="#64725c" font-size="12">RH</text>`;
    a+=`<line class="playhead" x1="${left}" y1="47" x2="${left}" y2="${bottom+17}" stroke="#72a500" stroke-width="2.5" opacity="0"/></svg>`;
    return a;
  }
  function renderScore() {
    const L=S.levels[state.level];
    $('levelTitle').textContent=L.title;
    $('levelDescription').textContent=L.description;
    $('difficultyFacts').innerHTML=L.facts.map(t=>`<span>${esc(t)}</span>`).join('');
    $('practiceGoal').textContent=L.goal;
    document.querySelectorAll('[data-level]').forEach(b=>{const yes=b.dataset.level===state.level;b.classList.toggle('is-active',yes);b.classList.toggle('active',yes);b.setAttribute('aria-pressed',String(yes));b.removeAttribute('aria-selected');b.tabIndex=yes?0:-1;});
    document.body.dataset.level=state.level;
    let html='';
    S.sections.forEach(s=>{
      html+=`<div class="section-heading" id="section-${s.id}"><div><span class="section-kicker">${s.startBar}–${s.endBar}마디 · ${fmt(startOf(s.startBar))}</span><h3>${esc(s.label)}</h3></div><p>${esc(s.tip)}</p></div>`;
      for(let b=s.startBar;b<=s.endBar;b++) {
        const m=S.measures[b-1];
        html+=`<article class="measure-card ${m.hold?'has-hold':''}" data-bar="${b}" tabindex="0" role="button" aria-label="${b}마디부터 연습"><div class="measure-top"><span class="measure-number">${String(b).padStart(2,'0')}<small>마디</small></span><div class="measure-chords">${m.chords.map(c=>`<span>${esc(c.symbol)}</span>`).join('')}</div><time>${fmt(startOf(b))}</time></div>${svgMeasure(m)}${m.tip?`<p class="measure-tip">${esc(m.tip)}</p>`:''}</article>`;
      }
    });
    $('score').innerHTML=html;
    $('score').style.setProperty('--score-zoom',state.zoom);
    currentBar=-1; currentNote=''; scrollBar=-1;
    rebuildEvents();updateLoop();updatePosition(true);
    renderFullScore();
  }
  function renderFullScore() {
    if(!window.BassFullScore||!$('fullScorePages'))return;
    const result=window.BassFullScore.render(S,state.level,{showFingering:state.showFingering});
    $('fullScorePages').innerHTML=result.html;
    $('fullScoreLevel').value=state.level;
    const levelLabel={beginner:'초급',intermediate:'중급',advanced:'상급'}[state.level];
    $('fullScoreSummary').textContent=`${levelLabel} · ${result.measureCount}마디 · ${result.pageCount}쪽`;
  }
  function printScore(view) {
    pause();
    document.body.dataset.printView=view;
    document.title=`${S.title} — ${S.levels[state.level].title} 베이스 TAB`;
    window.print();
  }
  function renderNav() {
    $('sectionList').innerHTML=S.sections.map(s=>`<button class="section-button" type="button" data-section="${s.id}"><span>${esc(s.label)}</span><small>${String(s.startBar).padStart(2,'0')}–${s.endBar} <em>${fmt(startOf(s.startBar))}</em></small></button>`).join('');
    const options=S.measures.map(m=>`<option value="${m.index}">${m.index}마디 · ${fmt(startOf(m.index))}</option>`).join('');
    $('loopStart').innerHTML=options;$('loopEnd').innerHTML=options;
    $('loopStart').value=state.loopStart;$('loopEnd').value=state.loopEnd;
  }
  function renderPhysicalGuide(note) {
    const panel=$('physicalGuide');if(!panel)return;
    if(!note){
      const tips=S.levels[state.level].physicalTips||[];
      panel.innerHTML=`<strong>추천 운지와 연주법</strong><p>${esc(tips[0]||'마디를 선택하거나 재생하면 왼손 손가락과 오른손 연주 방법을 표시해요.')}</p><p>손가락을 억지로 벌리지 말고, 표시된 손 위치로 이동해 보세요.</p>`;
      return;
    }
    const muted=note.type==='ghost'||note.technique==='ghost';
    const left=muted?'왼손을 줄에 가볍게 대어 음높이가 나지 않게 뮤트':note.leftFinger!==undefined?`${fingerNames[note.leftFinger]}${note.leftFinger?' · 왼손 '+note.leftFinger+'번':''}`:'손가락 제안 없음';
    const right=rightHandNames[note.rightHand]||techniqueNames[note.technique]||'핑거스타일로 편하게 연주';
    const position=note.fret===0?'개방현 · 누르지 않기':Number.isInteger(note.handPosition)?`${note.handPosition}프렛 부근${note.shift?' · 손 위치 이동':''}`:`${note.fret}프렛`;
    const warnings=(note.playabilityWarnings||[]).map(value=>`<p class="physical-warning">${esc(value)}</p>`).join('');
    panel.innerHTML=`<strong>추천 운지와 연주법</strong><dl><div><dt>왼손</dt><dd>${esc(left)}</dd></div><div><dt>오른손</dt><dd>${esc(right)}</dd></div><div><dt>손 위치</dt><dd>${esc(position)}</dd></div></dl>${warnings}<p>연주하지 않는 줄은 가볍게 막아 울림을 줄여 주세요. 손 크기와 편안한 자세에 맞춰 조정하세요.</p>`;
  }
  function renderFretboard(note) {
    const el=$('fretboard');if(!el)return;
    const count=S.tuning.length,names=stringNames(),start=note?.fret>7?clamp((note.handPosition||note.fret)-2,1,17):0,end=Math.min(24,start+7),columns=end-start+1;
    const bottom=36+(count-1)*22,height=bottom+20,w=440/columns;
    let out=`<div class="fretboard-label">현재 운지 <span>윗줄 ${names[count-1]} · 아랫줄 ${names[0]} · ${start}–${end}프렛</span></div><svg viewBox="0 0 500 ${height}" role="img" aria-label="${count}현 베이스 ${start}–${end}프렛 운지">`;
    if(note&&Number.isInteger(note.handPosition)&&note.handPosition>0){
      const from=Math.max(start,note.handPosition),to=Math.min(end,note.handPosition+(S.handSpan==='standard'?3:2));
      if(to>=from)out+=`<rect x="${42+(from-start)*w}" y="28" width="${(to-from+1)*w}" height="${bottom-19}" fill="#c8f567" opacity=".08" rx="5"/>`;
    }
    for(let f=start;f<=end;f++) {
      const x=42+(f-start+.5)*w;
      out+=`<text x="${x}" y="18" text-anchor="middle" fill="#a9b3a4" font-size="13">${f}</text>`;
      if(f>start)out+=`<line x1="${42+(f-start)*w}" y1="32" x2="${42+(f-start)*w}" y2="${bottom+7}" stroke="#4a5444"/>`;
    }
    for(let string=0;string<count;string++) {
      const y=36+(count-1-string)*22;
      out+=`<text x="15" y="${y+5}" fill="#d5decd" font-size="14">${names[string]}</text><line data-fretboard-string="${string}" x1="42" y1="${y}" x2="482" y2="${y}" stroke="#68735e" stroke-width="${1+(count-1-string)*.15}"/>`;
    }
    if(note&&note.type!=='ghost'&&note.fret>=start&&note.fret<=end){const x=42+(note.fret-start+.5)*w,y=36+(count-1-note.string)*22;out+=`<circle cx="${x}" cy="${y}" r="11" fill="#c8f567"/><text x="${x}" y="${y+4}" text-anchor="middle" fill="#182014" font-size="13" font-weight="700">${note.fret}</text>`;}
    out+='</svg>';
    if(note)out+=`<div class="fretboard-note">${note.type==='ghost'?'× · 왼손으로 가볍게 뮤트':`${names[note.string]}줄 · ${count-note.string}번 줄 · ${note.fret}프렛 · ${esc(note.name||'')}`}</div>`;
    else out+='<div class="fretboard-note">마디를 선택하면 누를 위치가 보여요</div>';
    el.innerHTML=out;renderPhysicalGuide(note);
  }
  function updatePosition(force=false) {
    const b=atBar(state.pos), m=S.measures[b-1], beat=clamp((state.pos-startOf(b))/beatSec,0,beatsPerBar-.0001), sec=getSection(b);
    $('progressRange').value=state.pos;
    $('progressText').textContent=`${fmt(state.pos)} / ${fmt(scoreEnd)}`;
    $('currentPosition').textContent=state.phase==='countin'?`준비 ${Math.min(meter[0],Math.max(1,Math.ceil((anchorAudio-ctx.currentTime)/(beatUnit*60/state.tempo))))}`:`${b} / ${S.measures.length}마디 · ${Math.floor(beat/beatUnit)+1}박`;
    const chord=m.chords.find(c=>beat>=c.beat&&beat<c.beat+c.duration)||m.chords[m.chords.length-1];
    $('currentChord').textContent=chord?.symbol||'—';
    if(force||b!==currentBar) {
      document.querySelectorAll('.measure-card.is-active').forEach(c=>c.classList.remove('is-active'));
      const card=document.querySelector(`.measure-card[data-bar="${b}"]`);card?.classList.add('is-active');
      document.querySelectorAll('.full-score-measure.is-current').forEach(c=>c.classList.remove('is-current'));
      const fullBar=document.querySelector(`.full-score-measure[data-full-bar="${b}"]`);
      if(state.view==='full'&&state.playing)fullBar?.classList.add('is-current');
      document.querySelectorAll('.section-button').forEach(n=>{n.classList.toggle('is-active',n.dataset.section===sec.id);n.setAttribute('aria-current',n.dataset.section===sec.id?'true':'false');});
      const scrollTarget=state.view==='full'?fullBar:card;
      if(state.playing&&state.autoScroll&&!state.followPaused&&scrollBar!==b&&scrollTarget){
        const r=scrollTarget.getBoundingClientRect();const h=window.innerHeight;
        // The sticky bar grows with wrapping/volume controls. Its actual lower
        // edge, not a fixed pixel guess, is the score's unobscured upper edge.
        // In score fullscreen the page transport is outside the visible surface.
        const toolbar=document.fullscreenElement?null:document.querySelector('.transport');
        const toolbarRect=toolbar?.getBoundingClientRect();
        const toolbarVisible=toolbarRect&&Number.isFinite(toolbarRect.top)&&Number.isFinite(toolbarRect.bottom)&&toolbarRect.bottom>toolbarRect.top&&toolbarRect.bottom>0&&toolbarRect.top<h;
        const topLimit=toolbarVisible?clamp(toolbarRect.bottom+16,16,Math.max(16,h-96)):16;
        const horizontalOff=state.view==='full'&&(r.left<16||r.right>window.innerWidth-16);
        if(r.top<topLimit||r.bottom>h-110||horizontalOff)scrollTarget.scrollIntoView({behavior:'smooth',block:'center',inline:'center'});
        scrollBar=b;
      }
      currentBar=b;
      notifyPracticeState();
    }
    document.querySelectorAll('.playhead').forEach(n=>n.setAttribute('opacity','0'));
    const head=document.querySelector(`.measure-card[data-bar="${b}"] .playhead`);
    if(head){const x=56+beat/beatsPerBar*600;head.setAttribute('x1',x);head.setAttribute('x2',x);head.setAttribute('opacity',state.playing?'1':'.45');}
    const note=events.find(n=>n.bar===b&&state.pos>=n.time-.015&&state.pos<n.endTime-.015);
    if(force||(note?.id||'')!==currentNote) {
      if(currentNote)$(currentNote)?.classList.remove('playing-note');
      currentNote=note?.id||'';if(currentNote)$(currentNote)?.classList.add('playing-note');
      renderFretboard(note||null);
    }
  }
  function updateLoop() {
    $('loopToggle').checked=state.loop;
    document.querySelectorAll('.measure-card').forEach(c=>c.classList.toggle('in-loop',state.loop&&Number(c.dataset.bar)>=state.loopStart&&Number(c.dataset.bar)<=state.loopEnd));
    notifyPracticeState();
  }
  function updateTempo() {
    $('tempoRange').min=Math.min(40,state.tempo);$('tempoRange').max=Math.max(240,state.tempo);
    $('tempoRange').value=state.tempo;$('tempoValue').textContent=Number(state.tempo.toFixed(1));
    $('speedValue').textContent=`${Math.round(state.tempo/S.bpm*100)}%`;
    savePrefs();
    notifyPracticeState();
  }
  async function ensureAudio() {
    if(!ctx) {
      const AC=window.AudioContext||window.webkitAudioContext;
      if(!AC)throw new Error('이 브라우저는 TAB 소리 재생을 지원하지 않아요. 최신 Chrome 또는 Edge에서 열어 주세요.');
      ctx=new AC();master=ctx.createGain();master.gain.value=.38;master.connect(ctx.destination);
      // Keep the user's local recording independent of the synthesized guide.
      // A Web Audio gain also works where mobile media-element volume is fixed.
      if(ctx.createMediaElementSource){
        try{localMediaSource=ctx.createMediaElementSource(localAudio);localSongGain=ctx.createGain();localSongGain.gain.value=state.songVolume/100;localMediaSource.connect(localSongGain);localSongGain.connect(ctx.destination);localAudio.volume=1;}
        catch(_){localSongGain=null;localAudio.volume=state.songVolume/100;}
      }
    }
    if(ctx.state==='suspended')await ctx.resume();
    return ctx;
  }
  function resetBus() {
    if(!ctx)return;
    if(runBus){const old=runBus;old.gain.cancelScheduledValues(ctx.currentTime);old.gain.setTargetAtTime(0,ctx.currentTime,.006);setTimeout(()=>{try{old.disconnect();}catch(_){}},80);}
    runBus=ctx.createGain();runBus.connect(master);synthScheduledUntilAudio=ctx.currentTime;runGeneration++;
    guideBus=ctx.createGain();guideBus.gain.value=state.bass?state.guideVolume/100:0;guideBus.connect(runBus);
    clickBus=ctx.createGain();clickBus.gain.value=state.metronome?state.clickVolume/100:0;clickBus.connect(runBus);
    countInBus=ctx.createGain();countInBus.gain.value=state.clickVolume/100;countInBus.connect(runBus);
  }
  // guide sound: 'classic' keeps the original triangle synth, others come from bassynth.js
  let guideToneName='finger';
  try{guideToneName=localStorage.getItem('bass-guide-tone-v1')||'finger';}catch(_){}
  const guideCache=new Map();
  function guideBuffer(midi){
    const tones=window.BTS&&window.BTS.TONES;
    if(!tones||!tones[guideToneName]||tones[guideToneName].classic||!Number.isInteger(midi))return null;
    const key=guideToneName+':'+midi;
    if(guideCache.has(key))return guideCache.get(key);
    const sr=24000,data=window.BTS.render(midi,guideToneName,sr),buf=ctx.createBuffer(1,data.length,sr);
    buf.getChannelData(0).set(data);guideCache.set(key,buf);return buf;
  }
  function setGuideTone(name){
    const tones=window.BTS&&window.BTS.TONES;
    if(!tones||!tones[name])return;
    guideToneName=name;guideCache.clear();
    try{localStorage.setItem('bass-guide-tone-v1',name);}catch(_){}
    const sel=$('guideTone');if(sel&&sel.value!==name)sel.value=name;
  }
  function tone(n,when,duration,output=guideBus) {
    if(!output)return;
    const env=ctx.createGain();env.connect(output);
    const length=Math.max(.055,duration*.9), velocity=(n.velocity||.72)*.72;
    if(n.type==='ghost') {
      const b=ctx.createBuffer(1,Math.ceil(ctx.sampleRate*.07),ctx.sampleRate),v=b.getChannelData(0);
      for(let i=0;i<v.length;i++)v[i]=(Math.random()*2-1)*Math.exp(-i/(ctx.sampleRate*.015));
      const src=ctx.createBufferSource();src.buffer=b;const filter=ctx.createBiquadFilter();filter.type='lowpass';filter.frequency.value=650;src.connect(filter);filter.connect(env);env.gain.setValueAtTime(.22,when);src.start(when);src.stop(when+.075);return;
    }
    const buffer=guideBuffer(n.midi);
    if(buffer){
      // modelled bass voice (bassynth.js): held for the note length, then a short release
      const src=ctx.createBufferSource();src.buffer=buffer;
      const level=velocity*1.45;
      env.gain.setValueAtTime(level,when);env.gain.setValueAtTime(level,when+length);env.gain.setTargetAtTime(.0001,when+length,.035);
      src.connect(env);src.start(when);src.stop(when+length+.3);return;
    }
    const f=440*Math.pow(2,(n.midi-69)/12);
    env.gain.setValueAtTime(0,when);env.gain.linearRampToValueAtTime(velocity,when+.007);env.gain.exponentialRampToValueAtTime(Math.max(.003,velocity*.42),when+Math.min(.15,length*.45));env.gain.setTargetAtTime(.0001,when+length*.72,Math.max(.018,length*.09));
    const fundamental=ctx.createOscillator();fundamental.type='triangle';fundamental.frequency.value=f;
    const filter=ctx.createBiquadFilter();filter.type='lowpass';filter.frequency.setValueAtTime(1300,when);filter.frequency.exponentialRampToValueAtTime(300,when+.15);fundamental.connect(filter);filter.connect(env);fundamental.start(when);fundamental.stop(when+length+.12);
    const overtone=ctx.createOscillator();overtone.type='sine';overtone.frequency.value=f*2;const gain=ctx.createGain();gain.gain.value=.24;overtone.connect(gain);gain.connect(env);overtone.start(when);overtone.stop(when+length+.12);
  }
  function click(when,accent=false,force=false) {
    if(!runBus)return;
    const o=ctx.createOscillator(),g=ctx.createGain();o.type='sine';o.frequency.value=accent?1400:1000;g.gain.setValueAtTime(.21,when);g.gain.exponentialRampToValueAtTime(.0001,when+.045);o.connect(g);g.connect(force?countInBus:clickBus);o.start(when);o.stop(when+.05);
  }
  function sourceTime() {
    if(state.source==='youtube'&&ytReady)return youtubeScoreTime();
    if(state.source==='local'&&localURL)return localAudio.currentTime-state.offset;
    const position=anchorSong+(ctx.currentTime-anchorAudio)*(state.tempo/S.bpm);
    if(state.loop){
      const start=startOf(state.loopStart),end=startOf(state.loopEnd+1);
      if(position>=end)return start+(position-end)%(end-start);
    }
    return position;
  }
  function sourceIsPlaying() {
    if(state.source==='youtube')return ytReady&&youtube.getPlayerState()===1;
    if(state.source==='local')return !localAudio.paused&&!localAudio.ended&&!localAudio.seeking&&!mediaWaiting&&localAudio.readyState>=3;
    return true;
  }
  function resumeHeldNote(position,when) {
    const end=state.loop?startOf(state.loopEnd+1):scoreEnd;
    const note=soundingEvents.find(n=>n.type!=='ghost'&&n.time<position-.001&&n.endTime>position+.02);
    if(note)tone(note,when,(Math.min(note.endTime,end)-position)/(state.tempo/S.bpm));
  }
  function prepareCountIn() {
    state.phase='countin';
    mixStatus(`${meter[0]}박 준비 후 함께 시작해요.`,'loading');
    for(let i=0;i<meter[0];i++)click(anchorAudio+i*beatUnit*60/state.tempo,i===0,true);
    anchorAudio+=beatsPerBar*60/state.tempo;
  }
  function setPlayingUI() {
    $('playBtn').classList.add('is-playing');$('playBtn').setAttribute('aria-label','일시정지');setPlayLabel('일시정지');
    updateSongButton();
    if(state.phase==='playing')mixStatus(state.source==='synth'?'베이스 가이드 재생 중':state.source==='youtube'?'원곡 + 베이스 가이드 재생 중':'내 음원 + 베이스 가이드 재생 중','playing');
    updatePosition(true);
  }
  function holdExternal() {
    if(!state.playing||state.source==='synth'||state.phase==='countin'||sourceStarting)return;
    if(state.phase!=='buffering'){resetBus();state.phase='buffering';mixStatus('음원이 잠시 멈췄어요. 다시 흐르면 가이드도 함께 이어집니다.','buffering');updatePosition(true);}
  }
  function reanchorExternal(actual) {
    resetBus();anchorAudio=ctx.currentTime;anchorSong=actual;scheduledUntil=actual;state.pos=actual;
    state.phase='playing';resumeHeldNote(actual,ctx.currentTime+.005);setPlayingUI();
  }
  function schedule(until) {
    const rate=state.tempo/S.bpm;
    const end=state.loop?startOf(state.loopEnd+1):scoreEnd;
    const limit=Math.min(until,end-.00001);
    if(limit<=scheduledUntil)return;
    for(const n of soundingEvents)if(n.time>=scheduledUntil-1e-6&&n.time<limit) {
      const when=anchorAudio+(n.time-anchorSong)/rate;
      if(when>=ctx.currentTime-.025)tone(n,Math.max(ctx.currentTime+.002,when),Math.min(n.duration*beatSec,end-n.time)/rate);
    }
    for(const c of clickEvents)if(c.time>=scheduledUntil-1e-6&&c.time<limit) {
      const when=anchorAudio+(c.time-anchorSong)/rate;
      if(when>=ctx.currentTime-.025)click(Math.max(ctx.currentTime+.002,when),c.accent);
    }
    scheduledUntil=limit;
  }
  function scheduleSynthLoop(untilAudio) {
    const fromAudio=synthScheduledUntilAudio;
    if(untilAudio<=fromAudio)return;
    const rate=state.tempo/S.bpm,start=startOf(state.loopStart),end=startOf(state.loopEnd+1);
    const durationAudio=(end-start)/rate;
    const firstBoundary=anchorAudio+(end-anchorSong)/rate;
    // Work on an absolute AudioContext timeline. Each window is half-open,
    // so a downbeat at a loop boundary is scheduled exactly once, in advance.
    const window=(referenceStart,audioStart,from,to,resume=false)=>{
      if(to<=from)return;
      if(resume&&audioStart>=from&&audioStart<to)resumeHeldNote(referenceStart,Math.max(ctx.currentTime+.002,audioStart));
      for(const n of soundingEvents){
        if(n.time<referenceStart||n.time>=end)continue;
        const when=audioStart+(n.time-referenceStart)/rate;
        if(when>=from&&when<to&&when>=ctx.currentTime-.025)
          tone(n,Math.max(ctx.currentTime+.002,when),Math.min(n.duration*beatSec,end-n.time)/rate);
      }
      for(const c of clickEvents){
        if(c.time<referenceStart||c.time>=end)continue;
        const when=audioStart+(c.time-referenceStart)/rate;
        if(when>=from&&when<to&&when>=ctx.currentTime-.025)
          click(Math.max(ctx.currentTime+.002,when),c.accent);
      }
    };
    if(fromAudio<firstBoundary)
      window(anchorSong,anchorAudio,fromAudio,Math.min(untilAudio,firstBoundary));
    if(untilAudio>firstBoundary){
      let cycle=Math.max(0,Math.floor((fromAudio-firstBoundary)/durationAudio));
      for(let begin=firstBoundary+cycle*durationAudio;begin<untilAudio;begin=firstBoundary+(++cycle)*durationAudio)
        window(start,begin,Math.max(fromAudio,begin),Math.min(untilAudio,begin+durationAudio),true);
    }
    synthScheduledUntilAudio=untilAudio;
  }
  function tick() {
    if(!state.playing||!ctx)return;
    if(state.phase==='countin') {
      if(ctx.currentTime<anchorAudio){
        // Schedule the first downbeat before the count-in finishes, so a late
        // timer tick cannot silently drop its first note.
        if(state.source==='synth'){
          if(state.loop)scheduleSynthLoop(ctx.currentTime+.13);
          else schedule(anchorSong+Math.max(0,ctx.currentTime+.13-anchorAudio)*(state.tempo/S.bpm));
        }
        updatePosition();return;
      }
      state.phase='playing';
      if(state.source!=='synth'){beginExternal();return;}
      setPlayingUI();
    }
    if(state.source!=='synth') {
      if(sourceStarting&&ctx.currentTime>externalDeadline){
        pause();
        const message=state.source==='youtube'?'원곡 재생이 시작되지 않았어요. 영상의 재생 버튼을 누르거나 내 음원 파일을 선택해 주세요.':'음원 재생을 확인하지 못했어요. 파일의 재생 버튼을 눌러 주세요.';
        mixStatus(message,'error');if(state.source==='youtube')$('youtubeStatus').textContent=message;
        toast(message);return;
      }
      if(!sourceIsPlaying()){holdExternal();return;}
      const actual=clamp(sourceTime(),0,scoreEnd);
      const advanced=lastExternalTime===null||Math.abs(actual-lastExternalTime)>.001;
      if(advanced){lastExternalTime=actual;lastExternalAdvance=ctx.currentTime;}
      if(sourceStarting){
        // YouTube seeking is asynchronous. Do not loop/seek again using its
        // previous currentTime while the requested position is still loading.
        if(Math.abs(actual-externalTarget)>.45||!advanced)return;
        sourceStarting=false;reanchorExternal(actual);
      }
      if(ctx.currentTime-lastExternalAdvance>.35){holdExternal();return;}
      if(state.phase==='buffering'&&!advanced)return;
      const predicted=anchorSong+(ctx.currentTime-anchorAudio)*(state.tempo/S.bpm);
      if(state.phase==='buffering'||(advanced&&Math.abs(actual-predicted)>.14))reanchorExternal(actual);
      state.pos=actual;
    } else state.pos=sourceTime();
    if(state.source==='synth'&&state.loop){
      scheduleSynthLoop(ctx.currentTime+.13);updatePosition();return;
    }
    const end=state.loop?startOf(state.loopEnd+1):scoreEnd;
    if(state.pos>=end-.015) {
      if(state.loop){seek(startOf(state.loopStart),false);return;}
      pause();state.pos=scoreEnd-.001;updatePosition(true);toast('끝까지 연습했어요. 수고했어요!');return;
    }
    schedule(state.pos+.13*(state.tempo/S.bpm));updatePosition();
  }
  async function beginExternal() {
    if(inputCaptureActive)return;
    const base=state.source==='youtube'?youtubeStart():0;
    const target=Math.max(0,state.pos+base+state.offset);
    const request=++externalRequest;
    sourceStarting=true;externalTarget=target-base-state.offset;externalDeadline=ctx.currentTime+8;
    state.phase='starting';mediaWaiting=false;lastExternalTime=externalTarget;lastExternalAdvance=ctx.currentTime;
    mixStatus('음원을 시작하고 있어요. 영상이나 파일이 재생되면 가이드가 따라갑니다.','starting');updateSongButton();
    if(state.source==='youtube') {
      youtube.seekTo(target,true);youtube.playVideo();
      $('youtubeStatus').textContent='영상이 재생되면 악보가 함께 움직입니다. 시작하지 않으면 영상의 재생 버튼을 눌러 주세요.';
    } else {
      try{
        localAudio.currentTime=target;localAudio.playbackRate=state.tempo/S.bpm;
        await localAudio.play();
      }catch(_){if(request===externalRequest){pause();toast('오디오 재생 버튼을 직접 눌러 주세요.');}return;}
    }
    if(request!==externalRequest||!state.playing)return;
    anchorSong=state.pos;anchorAudio=ctx.currentTime;scheduledUntil=state.pos;
  }
  async function play(options={}) {
    if(inputCaptureActive){toast('유튜브 소리 받기가 끝나면 연습 재생을 시작할 수 있어요.');return;}
    if(state.playing){pause();return;}
    if(playPending)return;
    syncVisibleView();
    const request=++playRequest;playPending=true;
    try {
      await ensureAudio();
      if(request!==playRequest)return;
      if(state.source==='local'&&!localURL){mixStatus('먼저 기기에 있는 음원 파일을 선택해 주세요.','error');toast('선택한 음원이 없어요. 음원 파일을 선택해 주세요.');return;}
      if(state.source==='youtube'){await loadYouTube();if(request!==playRequest||ytError)return;await setTempo(state.tempo);if(request!==playRequest)return;}
      if(state.pos>=scoreEnd-.02)state.pos=state.loop?startOf(state.loopStart):S.firstDownbeat;
      if(state.loop&&(state.pos<startOf(state.loopStart)||state.pos>=startOf(state.loopEnd+1)))state.pos=startOf(state.loopStart);
      resetBus();anchorSong=state.pos;anchorAudio=ctx.currentTime+.04;scheduledUntil=state.pos;
      state.playing=true;state.phase='playing';
      if(state.countIn&&!options.skipCountIn)prepareCountIn();
      else if(state.source!=='synth')await beginExternal();
      if(request!==playRequest||!state.playing)return;
      if(state.source==='synth')resumeHeldNote(state.pos,anchorAudio);
      setPlayingUI();clearInterval(timer);timer=setInterval(tick,25);tick();
    } catch(e){if(request===playRequest){toast(e.message||'재생을 시작할 수 없어요.');pause();mixStatus(e.message||'재생을 시작할 수 없어요.','error');}}
    finally{if(request===playRequest)playPending=false;}
  }
  function setPlayLabel(text) {
    const btn=$('playBtn'),span=btn.querySelector('[data-play-label],.button-label,.play-label');
    if(span)span.textContent=text;else btn.innerHTML=`<span class="play-symbol" aria-hidden="true">${text==='일시정지'?'Ⅱ':'▶'}</span><span>${text}</span>`;
  }
  function pause() {
    const wasStarting=sourceStarting;
    playRequest++;playPending=false;externalRequest++;sourceStarting=false;
    if(state.playing&&ctx&&state.phase!=='countin'&&!wasStarting)state.pos=clamp(sourceTime(),S.firstDownbeat,scoreEnd);
    state.playing=false;state.phase='paused';clearInterval(timer);timer=null;
    if(ytReady)try{youtube.pauseVideo();}catch(_){}
    localAudio.pause();resetBus();
    $('playBtn').classList.remove('is-playing');$('playBtn').setAttribute('aria-label','연습 재생');setPlayLabel('연습 재생');updatePosition(true);
    updateSongButton();mixStatus('일시정지 · 같은 위치에서 다시 시작할 수 있어요.','paused');
  }
  function setInputCaptureActive(value) {
    inputCaptureActive=value===true;
    if(inputCaptureActive)pause();
    for(const id of ['playBtn','songPlayBtn'])if($(id))$(id).disabled=inputCaptureActive;
    localAudio.controls=!inputCaptureActive;
    readyMixStatus();
    notifyPracticeState();
    return inputCaptureActive;
  }
  function syncVisibleView() {
    const selected=document.body.dataset.scoreView;
    if(selected==='cards'||selected==='full'){state.view=selected;return;}
    if(!window.BassFullScore||!$('fullScoreSection'))return;
    const r=$('fullScoreSection').getBoundingClientRect();
    state.view=r.top<window.innerHeight*.5&&r.bottom>160?'full':'cards';
  }
  function scrollToCurrentBar() {
    const selector=state.view==='full'?`.full-score-measure[data-full-bar="${atBar(state.pos)}"]`:`.measure-card[data-bar="${atBar(state.pos)}"]`;
    document.querySelector(selector)?.scrollIntoView({behavior:'smooth',block:'center',inline:'center'});
  }
  function pauseFollowing() {
    if(!state.playing||!state.autoScroll||state.followPaused)return false;
    state.followPaused=true;
    notifyPracticeState();
    return true;
  }
  function resumeFollowing() {
    state.autoScroll=true;state.followPaused=false;
    $('autoScrollToggle').checked=true;
    syncVisibleView();scrollBar=atBar(state.pos);
    scrollToCurrentBar();notifyPracticeState();
  }
  function seek(t,scroll=false) {
    if(scroll)syncVisibleView();
    state.pos=clamp(t,S.firstDownbeat,scoreEnd-.001);
    if(ctx){resetBus();anchorSong=state.pos;anchorAudio=ctx.currentTime+.025;scheduledUntil=state.pos;}
    if(state.playing){
      state.phase='playing';
      if(state.source!=='synth')beginExternal();
      else if(ctx)resumeHeldNote(state.pos,anchorAudio);
    }else{
      if(state.source==='youtube'&&ytReady)youtube.seekTo(youtubeTime(state.pos),true);
      if(state.source==='local'&&localURL)localAudio.currentTime=Math.max(0,state.pos+state.offset);
    }
    updatePosition(true);
    if(scroll)scrollToCurrentBar();
  }
  function changeLoop(update,target=null) {
    const counting=state.playing&&state.phase==='countin';
    const position=target??(state.playing&&ctx&&!counting&&!sourceStarting?clamp(sourceTime(),S.firstDownbeat,scoreEnd-.001):state.pos);
    update();updateLoop();
    const outside=state.loop&&(position<startOf(state.loopStart)||position>=startOf(state.loopEnd+1));
    state.pos=outside?startOf(state.loopStart):position;
    // A previous lookahead may already contain the next loop's first notes.
    // Cancel that bus before applying new bounds, then rebuild from this point.
    if(ctx){
      resetBus();anchorSong=state.pos;anchorAudio=ctx.currentTime+.025;scheduledUntil=state.pos;
      if(counting){
        prepareCountIn();
        if(state.source==='synth')resumeHeldNote(state.pos,anchorAudio);
      }else if(state.playing){
        if(state.source==='synth')resumeHeldNote(state.pos,anchorAudio);
        else{
          anchorAudio=ctx.currentTime;
          if(outside||target!==null)beginExternal();
          else resumeHeldNote(state.pos,ctx.currentTime+.005);
        }
      }else if(outside||target!==null){
        if(state.source==='youtube'&&ytReady)youtube.seekTo(youtubeTime(state.pos),true);
        if(state.source==='local'&&localURL)localAudio.currentTime=Math.max(0,state.pos+state.offset);
      }
    }
    updatePosition(true);
  }
  function setLoopRange({startBar,endBar,enabled=true,seekToStart=false}={}) {
    if(!Number.isInteger(startBar)||!Number.isInteger(endBar)||startBar<1||endBar<startBar||endBar>S.measures.length)throw new Error('현재 악보 안에서 올바른 반복 시작·끝 마디를 선택해 주세요.');
    if(typeof enabled!=='boolean'||typeof seekToStart!=='boolean')throw new Error('반복 설정이 올바르지 않아요.');
    if(inputCaptureActive)return false;
    changeLoop(()=>{
      state.loopStart=startBar;state.loopEnd=endBar;state.loop=enabled;
      $('loopStart').value=startBar;$('loopEnd').value=endBar;
    },seekToStart?startOf(startBar):null);
    return {startBar:state.loopStart,endBar:state.loopEnd,enabled:state.loop};
  }
  function applyTempo(value) {
    const v=state.source==='synth'?clamp(Number(value)||S.bpm,40,240):Math.max(1,Number(value)||S.bpm),changed=Math.abs(v-state.tempo)>.001;
    const counting=state.playing&&state.phase==='countin';
    if(changed&&state.playing&&ctx&&!counting)state.pos=clamp(sourceTime(),S.firstDownbeat,scoreEnd-.001);
    state.tempo=v;
    if(localURL&&Math.abs(localAudio.playbackRate-v/S.bpm)>.001)localAudio.playbackRate=v/S.bpm;
    if(changed&&state.playing&&ctx){
      resetBus();anchorSong=state.pos;anchorAudio=ctx.currentTime+.03;scheduledUntil=state.pos;
      if(counting)prepareCountIn();else state.phase='playing';
      if(state.source==='synth')resumeHeldNote(state.pos,anchorAudio);
      else if(!sourceStarting&&sourceIsPlaying()){
        anchorAudio=ctx.currentTime;resumeHeldNote(state.pos,ctx.currentTime+.005);
      }
    }
    updateTempo();
  }
  function setTempo(value) {
    const v=clamp(Number(value)||S.bpm,40,240);
    if(state.source!=='youtube'||!ytReady){applyTempo(v);return Promise.resolve();}
    const rates=youtube.getAvailablePlaybackRates()||[1];
    const closest=rates.length?rates.reduce((a,b)=>Math.abs(b-v/S.bpm)<Math.abs(a-v/S.bpm)?b:a,rates[0]):1;
    const actual=youtube.getPlaybackRate()||1;
    if(Math.abs(actual-closest)<.001){applyTempo(actual*S.bpm);return Promise.resolve();}
    if(ytRateRequest){clearTimeout(ytRateRequest.timer);ytRateRequest.resolve();ytRateRequest=null;}
    $('youtubeStatus').textContent='YouTube에서 지원하는 속도를 적용하고 있어요…';
    return new Promise(resolve=>{
      const request={resolve,timer:null};ytRateRequest=request;
      request.timer=setTimeout(()=>{
        if(ytRateRequest!==request)return;
        ytRateRequest=null;
        if(state.source==='youtube')applyTempo((youtube.getPlaybackRate()||1)*S.bpm);
        resolve();
      },1200);
      // The rate changes asynchronously; onPlaybackRateChange confirms it.
      youtube.setPlaybackRate(closest);
    });
  }
  function resetYouTube() {
    ytLoadGeneration++;
    clearTimeout(ytLoadTimer);ytLoadTimer=null;
    if(ytLoadReject){ytLoadReject(new Error('플레이어를 다시 연결합니다.'));ytLoadReject=null;}
    if(ytRateRequest){clearTimeout(ytRateRequest.timer);ytRateRequest.resolve();ytRateRequest=null;}
    ytReady=false;ytError=false;ytPromise=null;
    try{youtube?.destroy();}catch(_){}youtube=null;
    if(!$('youtubePlayer')){
      const placeholder=document.createElement('div');placeholder.id='youtubePlayer';
      ($('youtubeWrap').querySelector('.youtube-stage')||$('youtubeWrap')).appendChild(placeholder);
    }
  }
  function loadYouTube() {
    if(!S.videoId)return Promise.reject(new Error('이 곡에는 YouTube 링크가 없어요. 현재 악보와 같은 곡의 음원 파일을 연결해 주세요.'));
    if(ytReady)return Promise.resolve();if(ytPromise)return ytPromise;
    if(youtube||ytError)resetYouTube();
    const generation=++ytLoadGeneration;
    const current=()=>generation===ytLoadGeneration;
    $('youtubeStatus').textContent='YouTube 플레이어를 불러오고 있어요…';
    if(state.source==='youtube')mixStatus('원곡 플레이어를 연결하고 있어요…','loading');
    ytPromise=new Promise((resolve,reject)=>{
      ytLoadReject=reject;
      const fail=message=>{
        if(!current())return;
        ytLoadGeneration++;
        clearTimeout(ytLoadTimer);ytLoadTimer=null;ytLoadReject=null;
        if(state.source==='youtube'&&state.playing)pause();
        ytError=true;ytReady=false;ytPromise=null;
        $('youtubeStatus').textContent=message;
        if(state.source==='youtube')mixStatus(message,'error');
        reject(new Error(message));
      };
      ytLoadTimer=setTimeout(()=>fail('YouTube 연결을 확인하지 못했어요. 다시 연결하거나 내 음원 파일로 함께 연습해 주세요.'),15000);
      const create=()=>{
        if(!current())return;
        youtube=new YT.Player('youtubePlayer',{host:'https://www.youtube-nocookie.com',width:'100%',height:'270',videoId:S.videoId,
          playerVars:{playsinline:1,rel:0,origin:location.origin,start:Math.floor(youtubeStart())},events:{
            onReady:()=>{
              if(!current())return;
              clearTimeout(ytLoadTimer);ytLoadTimer=null;ytLoadReject=null;ytReady=true;ytError=false;applyMix();
              if(inputCaptureActive)youtube.pauseVideo();
              $('youtubeStatus').textContent='원곡 재생 준비 완료. 영상 안의 재생 버튼으로도 시작할 수 있어요.';
              if(state.source==='youtube')readyMixStatus();resolve();
            },
            onStateChange:e=>{
              if(!current())return;
              if(inputCaptureActive){if(e.data===1)youtube.pauseVideo();return;}
              if(state.source!=='youtube')return;
              if(e.data===3){holdExternal();return;}
              if(sourceStarting)return;
              if(e.data===1){
                if(!state.playing){
                  const request=++playRequest;
                  ensureAudio().then(()=>{
                    if(inputCaptureActive||request!==playRequest||state.source!=='youtube'||youtube.getPlayerState()!==1)return;
                    state.playing=true;state.phase='playing';
                    applyTempo((youtube.getPlaybackRate()||1)*S.bpm);
                    lastExternalTime=null;lastExternalAdvance=ctx.currentTime;
                    reanchorExternal(clamp(youtubeScoreTime(),0,scoreEnd));
                    clearInterval(timer);timer=setInterval(tick,25);tick();
                  }).catch(e=>{pause();mixStatus(e.message||'오디오 가이드를 시작하지 못했어요.','error');});
                }else{
                  lastExternalTime=null;lastExternalAdvance=ctx.currentTime;
                  reanchorExternal(clamp(youtubeScoreTime(),0,scoreEnd));
                }
              }else if((e.data===2||e.data===0)&&state.playing&&state.phase!=='countin')pause();
            },
            onPlaybackRateChange:e=>{
              if(!current())return;
              const request=ytRateRequest;ytRateRequest=null;if(request)clearTimeout(request.timer);
              if(state.source==='youtube'){
                applyTempo(e.data*S.bpm);
                $('youtubeStatus').textContent=`YouTube 재생 속도 ${Math.round(e.data*100)}% · 악보 속도도 함께 맞췄어요.`;
              }
              request?.resolve();
            },
            onAutoplayBlocked:()=>{
              if(!current()||state.source!=='youtube')return;
              pause();
              const message='영상 안의 재생 버튼을 한 번 눌러 주세요. 노래가 시작되면 가이드와 악보가 따라갑니다.';
              $('youtubeStatus').textContent=message;mixStatus(message,'error');
            },
            onError:e=>fail(`YouTube 재생 오류 (${e.data}). 다시 연결하거나 내 음원 파일로 함께 연습해 주세요.`)
          }});
      };
      if(window.YT?.Player)create();else {
        window.onYouTubeIframeAPIReady=create;
        if(ytScript)ytScript.remove();
        ytScript=document.createElement('script');ytScript.src='https://www.youtube.com/iframe_api';
        ytScript.onerror=()=>fail('YouTube에 연결하지 못했어요. 다시 연결하거나 내 음원 파일을 선택해 주세요.');
        document.head.appendChild(ytScript);
      }
    });
    return ytPromise;
  }
  async function switchSource(mode) {
    const request=++sourceRequest;
    pause();state.source=['synth','youtube','local'].includes(mode)?mode:'synth';
    if(state.source==='youtube'&&!S.videoId){state.source='synth';toast('이 곡에는 YouTube 링크가 없어요. 내 음원 파일을 연결해 주세요.');}
    mode=state.source;state.offset=offsets[mode]||0;
    $('sourceMode').value=mode;$('audioOffset').value=state.offset;
    $('youtubeWrap').hidden=mode!=='youtube';$('localAudioWrap').hidden=mode!=='local';
    for(const id of ['audioOffset','offsetEarlierBtn','offsetLaterBtn','offsetResetBtn'])if($(id))$(id).disabled=mode==='synth';
    $('sourceHelp').textContent=mode==='synth'?'악보의 베이스 가이드음을 재생해요. 같은 곡의 음원을 연결하면 노래와 함께 연습할 수 있어요.':mode==='youtube'?`${youtubeStart()>0?`원본 영상 ${fmt(youtubeStart())}부터 받은 구간입니다. `:''}연결한 영상 위에 선택한 난이도의 가이드음을 겹쳐 들어요. 베이스를 직접 연주할 때는 가이드 음량을 낮춰 보세요.`:'선택한 음원과 베이스 가이드를 함께 들어요. 파일은 이 브라우저에서만 재생됩니다.';
    applyMix();updateSongButton();readyMixStatus();
    if(mode==='youtube')try{await loadYouTube();}catch(e){if(request===sourceRequest)toast(e.message);}
    return request===sourceRequest;
  }
  async function playWithSong() {
    if(inputCaptureActive){toast('유튜브 소리 받기가 끝나면 원곡과 함께 연습할 수 있어요.');return;}
    if(state.playing&&state.source!=='synth'){pause();return;}
    if(playPending)return;
    const sourceIntent=sourceRequest,playIntent=playRequest;
    // Audio activation is requested inside this click, before loading the iframe.
    try{await ensureAudio();}catch(e){mixStatus(e.message,'error');return;}
    if(sourceIntent!==sourceRequest||playIntent!==playRequest)return;
    if(state.source==='synth'){
      const next=localURL?'local':S.videoId?'youtube':'local';
      const switched=await switchSource(next);
      if(!switched||ytError)return;
      if(next==='local'&&!localURL){$('localAudioInput').focus();mixStatus('현재 악보와 같은 곡의 음원 파일을 선택해 주세요.');return;}
    }
    state.bass=true;$('bassToggle').checked=true;applyMix();
    await play({skipCountIn:true});
  }
  function midiBytes() {
    const ppq=480, ev=[];
    const add=(t,data,order=1)=>ev.push({t:Math.round(t),data,order});
    const tempo=Math.round(60000000/state.tempo);
    add(0,[0xff,0x51,3,(tempo>>16)&255,(tempo>>8)&255,tempo&255],0);
    add(0,[0xff,0x58,4,meter[0],Math.log2(meter[1]),24*beatUnit,8],0);add(0,[0xc0,33],0);
    soundingEvents.forEach(n=>{
      if(n.type==='rest'||n.type==='ghost')return;
      const t=(n.time-S.firstDownbeat)/beatSec*ppq;
      add(t,[0x90,n.midi,Math.round((n.velocity||.72)*100)]);add(t+n.duration*ppq*.9,[0x80,n.midi,0],0);
    });
    add(S.measures.length*beatsPerBar*ppq,[0xff,0x2f,0],2);ev.sort((a,b)=>a.t-b.t||a.order-b.order);
    const vlq=n=>{const b=[n&127];while((n>>=7)>0)b.unshift((n&127)|128);return b;};
    let last=0,track=[];ev.forEach(e=>{track.push(...vlq(e.t-last),...e.data);last=e.t;});
    const len=track.length;
    return new Uint8Array([77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,(len>>>24)&255,(len>>>16)&255,(len>>>8)&255,len&255,...track]);
  }
  function downloadMIDI() {
    const blob=new Blob([midiBytes()],{type:'audio/midi'}),url=URL.createObjectURL(blob),a=document.createElement('a');
    const filename=S.title.replace(/[^\p{L}\p{N}._-]+/gu,'-').slice(0,60)||'bass-tab';
    a.href=url;a.download=`${filename}-${state.level}-${state.tempo}bpm.mid`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('현재 난이도의 베이스 MIDI를 저장했어요. 뮤트음은 MIDI에서 생략됩니다.');
  }
  function wire() {
    const toneSelect=$('guideTone');
    if(toneSelect&&window.BTS){
      toneSelect.innerHTML=Object.entries(window.BTS.TONES).map(([k,v])=>`<option value="${k}">${esc(k==='classic'?'기존 가이드음':v.n)}</option>`).join('');
      if(!window.BTS.TONES[guideToneName])guideToneName='finger';
      toneSelect.value=guideToneName;
      toneSelect.addEventListener('change',()=>{setGuideTone(toneSelect.value);auditionPitch(33);toast(`가이드 음색: ${toneSelect.options[toneSelect.selectedIndex].text}`);});
    }
    if($('showFingeringToggle')){
      $('showFingeringToggle').checked=state.showFingering;
      $('showFingeringToggle').addEventListener('change',e=>{state.showFingering=e.target.checked;renderScore();savePrefs();});
    }
    $('levelTabs').addEventListener('click',e=>{const b=e.target.closest('[data-level]');if(!b)return;pause();state.view='cards';state.level=b.dataset.level;renderScore();savePrefs();});
    $('levelTabs').addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight'].includes(e.key))return;e.preventDefault();const levels=Object.keys(S.levels),i=levels.indexOf(state.level),k=levels[(i+(e.key==='ArrowRight'?1:levels.length-1))%levels.length];document.querySelector(`[data-level="${k}"]`)?.click();document.querySelector(`[data-level="${k}"]`)?.focus();});
    $('sectionList').addEventListener('click',e=>{const b=e.target.closest('[data-section]');if(!b)return;state.view='cards';const s=S.sections.find(s=>s.id===b.dataset.section);seek(startOf(s.startBar));$('section-'+s.id)?.scrollIntoView({behavior:'smooth',block:'start'});});
    $('score').addEventListener('click',e=>{const c=e.target.closest('[data-bar]');if(c){state.view='cards';seek(startOf(Number(c.dataset.bar)));}});
    $('score').addEventListener('keydown',e=>{if(e.key==='Enter'||e.code==='Space'){const c=e.target.closest('[data-bar]');if(c){e.preventDefault();e.stopPropagation();state.view='cards';seek(startOf(Number(c.dataset.bar)));}}});
    $('playBtn').addEventListener('click',play);
    $('stopBtn').addEventListener('click',()=>{pause();seek(state.loop?startOf(state.loopStart):S.firstDownbeat);});
    $('prevBtn').addEventListener('click',()=>seek(startOf(Math.max(1,atBar(state.pos)-1)),true));
    $('nextBtn').addEventListener('click',()=>seek(startOf(Math.min(S.measures.length,atBar(state.pos)+1)),true));
    $('progressRange').min=S.firstDownbeat;$('progressRange').max=scoreEnd-.001;$('progressRange').step=.01;
    $('progressRange').addEventListener('input',e=>seek(Number(e.target.value)));
    $('currentBarBtn').addEventListener('click',()=>{syncVisibleView();scrollToCurrentBar();});
    $('settingsBtn').addEventListener('click',()=>$('practiceSettings').scrollIntoView({behavior:'smooth',block:'start'}));
    $('songSettingsBtn')?.addEventListener('click',()=>$('songMixer').scrollIntoView({behavior:'smooth',block:'start'}));
    $('songPlayBtn')?.addEventListener('click',playWithSong);
    $('tempoRange').addEventListener('input',e=>setTempo(e.target.value));
    document.querySelectorAll('[data-speed]').forEach(b=>b.addEventListener('click',()=>setTempo(S.bpm*Number(b.dataset.speed))));
    $('loopToggle').addEventListener('change',e=>changeLoop(()=>{state.loop=e.target.checked;}));
    for(const key of ['loopStart','loopEnd'])$(key).addEventListener('change',e=>changeLoop(()=>{state[key]=Number(e.target.value);if(state.loopStart>state.loopEnd){if(key==='loopStart')state.loopEnd=state.loopStart;else state.loopStart=state.loopEnd;}$('loopStart').value=state.loopStart;$('loopEnd').value=state.loopEnd;}));
    $('loopSectionBtn').addEventListener('click',()=>{const s=getSection(atBar(state.pos));changeLoop(()=>{state.loopStart=s.startBar;state.loopEnd=s.endBar;state.loop=true;$('loopStart').value=state.loopStart;$('loopEnd').value=state.loopEnd;},startOf(s.startBar));toast(`${s.label} · ${s.startBar}–${s.endBar}마디를 반복해요.`);});
    for(const [id,key] of [['metronomeToggle','metronome'],['bassToggle','bass'],['countInToggle','countIn'],['autoScrollToggle','autoScroll']])$(id).addEventListener('change',e=>{
      state[key]=e.target.checked;
      if(key==='autoScroll'){state.followPaused=false;scrollBar=-1;notifyPracticeState();}
      if(key==='bass'||key==='metronome')applyMix();
    });
    $('zoomRange').addEventListener('input',e=>{state.zoom=Number(e.target.value);$('score').style.setProperty('--score-zoom',state.zoom);document.body.classList.toggle('score-large',state.zoom>1.1);});
    $('printBtn').addEventListener('click',()=>printScore('full'));
    $('fullScorePrintBtn').addEventListener('click',()=>printScore('full'));
    $('fullScoreJumpBtn').addEventListener('click',()=>{pause();state.view='full';$('fullScoreSection').scrollIntoView({behavior:'smooth',block:'start'});});
    $('backToPracticeBtn').addEventListener('click',()=>{state.view='cards';document.querySelector(`.measure-card[data-bar="${atBar(state.pos)}"]`)?.scrollIntoView({behavior:'smooth',block:'center'});});
    $('fullScoreLevel').addEventListener('change',e=>{pause();state.view='full';state.level=e.target.value;renderScore();savePrefs();});
    $('fullScoreScale').addEventListener('change',e=>{const fit=e.target.value==='fit';$('fullScorePages').classList.toggle('is-fit',fit);$('fullScorePages').style.setProperty('--sheet-width',`${900*(fit?1:Number(e.target.value)/100)}px`);});
    window.addEventListener?.('afterprint',()=>{delete document.body.dataset.printView;document.title=`${S.title} · 베이스 연습실`;});
    $('midiBtn').addEventListener('click',downloadMIDI);
    $('fullscreenBtn').addEventListener('click',async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.querySelector('.score-paper').requestFullscreen();}catch(_){toast('이 브라우저에서는 전체화면을 지원하지 않아요.');}});
    $('sourceMode').addEventListener('change',e=>switchSource(e.target.value));
    for(const [key,ids] of Object.entries(volumeControls))for(const id of ids)$(id)?.addEventListener('input',e=>{state[key]=clamp(Number(e.target.value)||0,0,100);applyMix();savePrefs();});
    $('audioOffset').addEventListener('input',e=>updateOffset(e.target.value,{preserveInput:true}));
    $('audioOffset').addEventListener('change',e=>updateOffset(e.target.value));
    $('offsetEarlierBtn')?.addEventListener('click',()=>updateOffset(state.offset-.05));
    $('offsetLaterBtn')?.addEventListener('click',()=>updateOffset(state.offset+.05));
    $('offsetResetBtn')?.addEventListener('click',()=>updateOffset(0));
    $('youtubeRetryBtn')?.addEventListener('click',async()=>{pause();resetYouTube();if(state.source!=='youtube')await switchSource('youtube');else try{await loadYouTube();}catch(e){toast(e.message);}});
    $('useLocalBtn')?.addEventListener('click',()=>{switchSource('local');$('localAudioInput').focus();});
    $('localAudioInput').addEventListener('change',e=>{const f=e.target.files[0];if(!f)return;pause();attachLocalAudio(f);switchSource('local');});
    localAudio.addEventListener('play',()=>{
      if(inputCaptureActive){localAudio.pause();return;}
      if(state.source==='local'&&(!state.playing||state.phase==='countin')){
        const request=++playRequest;
        ensureAudio().then(()=>{
          if(inputCaptureActive||request!==playRequest||state.source!=='local'||localAudio.paused)return;
          state.playing=true;state.phase='playing';lastExternalTime=null;lastExternalAdvance=ctx.currentTime;
          applyTempo(localAudio.playbackRate*S.bpm);reanchorExternal(clamp(localAudio.currentTime-state.offset,0,scoreEnd));clearInterval(timer);timer=setInterval(tick,25);tick();
        }).catch(e=>{pause();toast(e.message||'오디오 가이드를 시작하지 못했어요.');});
      }
    });
    localAudio.addEventListener('pause',()=>{if(state.source==='local'&&state.playing&&!sourceStarting&&!localAudio.ended)pause();});
    localAudio.addEventListener('waiting',()=>{if(state.source==='local'){mediaWaiting=true;holdExternal();}});
    localAudio.addEventListener('seeking',()=>{if(state.source==='local'){mediaWaiting=true;holdExternal();}});
    localAudio.addEventListener('playing',()=>{if(inputCaptureActive){localAudio.pause();return;}if(state.source==='local'){mediaWaiting=false;lastExternalTime=null;lastExternalAdvance=ctx?.currentTime||0;}});
    localAudio.addEventListener('canplay',()=>{if(state.source==='local')mediaWaiting=false;});
    localAudio.addEventListener('seeked',()=>{if(state.source==='local'){
      mediaWaiting=false;lastExternalTime=null;lastExternalAdvance=ctx?.currentTime||0;
      if(!state.playing){state.pos=clamp(localAudio.currentTime-state.offset,S.firstDownbeat,scoreEnd-.001);updatePosition(true);}
      else if(!sourceStarting&&sourceIsPlaying())reanchorExternal(clamp(localAudio.currentTime-state.offset,0,scoreEnd));
    }});
    localAudio.addEventListener('ratechange',()=>{if(state.source==='local')applyTempo(localAudio.playbackRate*S.bpm);});
    localAudio.addEventListener('ended',()=>{
      if(state.source!=='local'||!state.playing||!localAudio.ended)return;
      // The media element may end before the next 25 ms transport tick.
      const end=startOf(state.loopEnd+1)+state.offset;
      if(state.loop&&Math.abs(localAudio.currentTime-end)<=.015){
        seek(startOf(state.loopStart));return;
      }
      pause();toast('오디오 파일 재생이 끝났어요.');
    });
    localAudio.addEventListener('error',()=>{if(state.source==='local'){pause();const message='이 오디오 파일을 읽지 못했어요. MP3, WAV 등 지원되는 파일을 선택해 주세요.';$('localAudioStatus').textContent=message;mixStatus(message,'error');}});
    document.addEventListener('keydown',e=>{
      const interactive=isInteractiveTarget(e.target);
      if(e.code==='Space'&&!e.defaultPrevented&&!interactive&&!e.repeat&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.shiftKey){e.preventDefault();play();}
      if(!e.defaultPrevented&&!isScrollControlTarget(e.target)&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&['PageUp','PageDown','Home','End','ArrowUp','ArrowDown'].includes(e.key))pauseFollowing();
      if(e.key==='Escape'&&state.playing)pause();
    });
    // Only intentional input suspends following. The scroll event itself is
    // deliberately ignored so our own smooth scroll cannot turn following off.
    document.addEventListener('wheel',e=>{if(!e.ctrlKey&&!isScrollControlTarget(e.target)&&(Math.abs(e.deltaY||0)+Math.abs(e.deltaX||0)>0))pauseFollowing();},{passive:true});
    let touchStart=null;
    document.addEventListener('touchstart',e=>{const touch=e.touches?.[0];touchStart=touch&&!isScrollControlTarget(e.target)?{x:touch.clientX,y:touch.clientY}:null;},{passive:true});
    document.addEventListener('touchmove',e=>{const touch=e.touches?.[0];if(touchStart&&touch&&Math.abs(touch.clientX-touchStart.x)+Math.abs(touch.clientY-touchStart.y)>8)pauseFollowing();},{passive:true});
    document.addEventListener('touchend',()=>{touchStart=null;},{passive:true});
    document.addEventListener('touchcancel',()=>{touchStart=null;},{passive:true});
    document.addEventListener('visibilitychange',()=>{if(document.hidden&&state.playing)pause();});
  }
  updateSongMetadata();renderNav();renderScore();updateTempo();wire();applyMix();updateSongButton();readyMixStatus();
  for(const id of ['audioOffset','offsetEarlierBtn','offsetLaterBtn','offsetResetBtn'])if($(id))$(id).disabled=true;
  // Public deterministic data for downloaded MIDI and transparent score provenance.
  async function auditionPitch(midi){
    if(inputCaptureActive||!Number.isInteger(midi)||midi<0||midi>127)return;
    pause();await ensureAudio();
    if(inputCaptureActive)return;
    const output=ctx.createGain();output.gain.value=state.guideVolume/100;output.connect(master);
    tone({midi,type:'note',velocity:.8},ctx.currentTime+.015,.64,output);
    setTimeout(()=>output.disconnect(),900);
  }
  window.BassPractice={getLoopProject:()=>loopProject,setLoopProject:value=>{loopProject=value;notifyPracticeState();},needsPitchReview,auditionPitch,setGuideTone,getGuideTone:()=>guideToneName,seekNote:(bar,beat)=>seek(startOf(clamp(Math.round(bar),1,S.measures.length))+clamp(beat,0,beatsPerBar-.001)*beatSec),getState:practiceState,getScore:()=>S,getAudioFile:()=>localFile,getPlaybackSettings,get score(){return S;},validateScore,validatePlaybackSettings,loadScore,pause,setInputCaptureActive,setLoopRange,setTempo,resumeFollowing,
    seekBar:n=>seek(startOf(clamp(Math.round(Number(n)||1),1,S.measures.length))),midiBytes};
})();
