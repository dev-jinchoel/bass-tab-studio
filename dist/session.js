// The overview draws the selected arrangement, so rests, note density and timing
// agree with the score and the transport. No audio recording is needed to draw it.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const player = window.BassPractice;
  const track = $('mapTrack'), canvas = $('noteMap'), seek = $('mapSeek');
  if (!player || !canvas || !track || !seek) return;
  const ctx = canvas.getContext('2d');
  let pendingStart = null, lastScore, lastLevel, storageKey, saved = [];
  const levels = {beginner:'초급',intermediate:'중급',advanced:'상급'};
  const catalog = window.BassRepertoire || {};

  function keyFor(score) {
    // Include the time grid: a different excerpt or bar alignment is a different loop set.
    return 'bassroom.loops.1.' + JSON.stringify([score.videoId || score.title, score.kind,
      score.youtubeStart||0, score.firstDownbeat, score.bpm, score.meter, score.measures.length]);
  }
  function message(value) { $('mapFeedback').textContent = value; }
  function storeLoops(next) {
    try { localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch (_) { message('이 브라우저에 저장할 수 없어요.'); return false; }
    saved = next; renderLoops(); return true;
  }
  function renderLoops() {
    const list = $('myLoops'); list.replaceChildren();
    if (!saved.length) return;
    for (const loop of saved) {
      const chip = document.createElement('span');
      const open = document.createElement('button'), remove = document.createElement('button');
      open.type = remove.type = 'button';
      open.textContent = loop.a===loop.b?loop.a+'마디':loop.a+'–'+loop.b+'마디';
      open.title = '저장한 구간 반복';
      open.addEventListener('click', () => {
        pendingStart = null;
        player.setLoopRange({startBar:loop.a,endBar:loop.b,enabled:true,seekToStart:true});
        message(open.textContent+' 반복을 불러왔어요.');
      });
      remove.textContent='×'; remove.setAttribute('aria-label',open.textContent+' 저장 해제');
      remove.addEventListener('click', () => {
        if (storeLoops(saved.filter(item=>item!==loop))) message('저장한 구간을 지웠어요.');
      });
      chip.append(open, remove); list.append(chip);
    }
  }
  function draw(score, level) {
    if (!ctx) return;
    const w=track.clientWidth,h=track.clientHeight;
    if (!w || !h) return;
    const ratio=Math.min(window.devicePixelRatio||1,2);
    canvas.width=Math.round(w*ratio); canvas.height=Math.round(h*ratio);
    ctx.setTransform(ratio,0,0,ratio,0,0); ctx.clearRect(0,0,w,h);
    const n=score.measures.length, barWidth=w/n, barBeats=score.meter[0]*4/score.meter[1];
    let min=Infinity,max=-Infinity;
    for (const bar of score.measures) for (const note of bar.notes[level]) {
      if(note.type==='note'){min=Math.min(min,note.midi);max=Math.max(max,note.midi);}
    }
    const colors=['#a997f3','#b9a7ff','#7ed9c8','#edb090'];
    for(let i=0;i<score.sections.length;i++){
      const s=score.sections[i],x=(s.startBar-1)*barWidth;
      ctx.fillStyle=i%2?'#222431':'#1d202c';
      ctx.fillRect(x,0,(s.endBar-s.startBar+1)*barWidth,h);
      ctx.fillStyle='#3e4252';ctx.fillRect(x,0,1,h);
      ctx.fillStyle=colors[i%colors.length];
      for(let j=s.startBar-1;j<s.endBar;j++){
        for(const note of score.measures[j].notes[level]){
          if(note.type==='rest')continue;
          const y=h-7-(note.midi-min)/Math.max(8,max-min)*(h-14);
          ctx.fillRect((j+note.beat/barBeats)*barWidth,y,Math.max(1.4,note.duration/barBeats*barWidth-.5),2.5);
        }
      }
    }
  }
  // Reuse the actual engraved measures: the desk and full score share the same frets and rhythm.
  let deskState={}, deskFirst=1, reviewNotes=[], lastReview=-1, selection=null;
  const noteNames=['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
  const nameOf=midi=>noteNames[midi%12]+(Math.floor(midi/12)-1);
  const beatOf=(beat,score)=>Number((1+beat*score.meter[1]/4).toFixed(2));
  let preview=null;
  const reviewList=$('publicReviewBars'),reviewBlank=$('publicReviewEmpty'),reviewCheck=$('publicReviewCheck');
  const reviewAligned=$('publicReviewAligned'),reviewMessage=$('publicReviewResult'),topButton=$('publicBackTop');
  let checkVersion=0, reviewAudioFile=null, worker=null, cancelRange=null;
  let audioCacheFile=null,audioCache=null;
  function clearNoteCheck(){
    checkVersion++;cancelRange?.();cancelRange=null;worker?.terminate();worker=null;
    if(reviewCheck)reviewCheck.disabled=false;
    if(reviewMessage)reviewMessage.textContent='';
    if(reviewAligned)reviewAligned.checked=false;
  }
  function updatePriority(){
    if(!reviewList)return;
    const buckets=new Map();
    for(const entry of reviewNotes){
      if(!buckets.has(entry.bar))buckets.set(entry.bar,[]);
      buckets.get(entry.bar).push(entry);
    }
    const sorted=[...buckets].sort((a,b)=>b[1].length-a[1].length||a[0]-b[0]).slice(0,5);
    reviewBlank.hidden=sorted.length>0;
    reviewList.replaceChildren(...sorted.map(([bar,entries])=>{
      const first=entries[0], control=document.createElement('button');
      control.type='button';control.textContent=bar+'마디 · '+entries.length+'음';
      control.addEventListener('click',()=>{
        player.pause();player.setLoopRange({startBar:bar,endBar:bar,enabled:true});
        player.seekNote(bar,first.beat);inspect(bar,first.beat);
        $('inspectNoteSelect').focus({preventScroll:true});
      });
      return control;
    }));
  }
  const onScroll=()=>{
    if(topButton)topButton.hidden=window.scrollY<Math.max(250,window.innerHeight*.65);
  };
  if(topButton){
    window.addEventListener('scroll',onScroll,{passive:true});window.addEventListener('resize',onScroll);
    topButton.addEventListener('click',()=>{
      const anchor=document.querySelector('#studioTop a');
      anchor?.focus({preventScroll:true});
      window.scrollTo({top:0,behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    });
    onScroll();
  }
  async function loadReviewAudio(file){
    if(audioCacheFile===file&&audioCache)return audioCache;
    if(file.size>100*1024*1024)throw new Error('100MB보다 작은 음원으로 확인해 주세요.');
    const Decode=window.OfflineAudioContext||window.webkitOfflineAudioContext;
    if(!Decode)throw new Error('이 브라우저에서는 재분석을 지원하지 않아요.');
    const audio=await new Decode(1,1,22050).decodeAudioData(await file.arrayBuffer());
    if(audio.duration>480)throw new Error('8분 이하 음원을 선택해 주세요.');
    if(file===player.getAudioFile()){audioCacheFile=file;audioCache=audio;}
    return audio;
  }
  function queryPitch(payload){
    return new Promise((resolve,reject)=>{
      const w=new Worker(new URL('./review-range-worker.js?v=20261214',document.baseURI));worker=w;
      const finish=(fn,value)=>{clearTimeout(timer);w.terminate();if(worker===w){worker=null;cancelRange=null;}fn(value);};
      const timer=setTimeout(()=>finish(reject,new Error('재분석이 지연됐어요. 다시 시도해 주세요.')),10000);
      cancelRange=()=>finish(resolve,{midi:null});
      w.onmessage=({data})=>finish(resolve,data);
      w.onerror=()=>finish(reject,new Error('이 구간을 재분석하지 못했어요.'));
      w.postMessage(payload,[payload.samples.buffer]);
    });
  }
  reviewAligned?.addEventListener('change',()=>{
    if(!reviewAligned.checked){clearNoteCheck();}
  });
  reviewCheck?.addEventListener('click',async()=>{
    if(!selection)return;
    const file=player.getAudioFile();
    if(!file){reviewMessage.textContent='먼저 원곡 파일을 연결해 주세요. 영상 링크만으로는 확인할 수 없어요.';return;}
    if(!reviewAligned.checked){reviewMessage.textContent='같은 녹음인지 확인하고 시작 위치를 맞춘 뒤 체크해 주세요.';return;}
    const target=selection,offset=player.getPlaybackSettings().offsets?.local||0;
    const note=target.score.measures[target.bar-1].notes[target.level].find(n=>n.type==='note'&&n.beat===target.beat);
    if(!note)return;
    const seq=++checkVersion;
    const beat=60/target.score.bpm;
    const t=target.score.firstDownbeat+((target.bar-1)*target.score.meter[0]*4/target.score.meter[1]+note.beat)*beat+offset;
    const duration=beat*note.duration;
    if(!Number.isFinite(duration)||duration<=0){reviewMessage.textContent='이 음의 길이를 확인하지 못했어요.';return;}
    reviewCheck.disabled=true;reviewMessage.textContent='로컬 음원을 재분석하고 있어요…';
    try{
      const audio=await loadReviewAudio(file);
      if(seq!==checkVersion||selection!==target||player.getAudioFile()!==file)return;
      if(t<0||t>=audio.duration)throw new Error('선택한 음이 파일 범위를 벗어났어요. 원곡 시작 위치를 확인해 주세요.');
      const rate=audio.sampleRate, from=Math.max(0,Math.floor((t-.22)*rate)), to=Math.min(audio.length,Math.ceil((t+Math.min(duration,1.5)+.24)*rate));
      const left=audio.getChannelData(0), right=audio.numberOfChannels>1?audio.getChannelData(1):null;
      const pick=right?BassAnalyzer.preferredBassChannel(left.subarray(from,to),right.subarray(from,to),rate):0;
      const samples=Float32Array.from(left.subarray(from,to),(v,i)=>pick===1?right[from+i]:pick===null?(v+right[from+i])*.5:v);
      const found=await queryPitch({samples,rate,strings:target.score.tuning.length,start:t-from/rate,end:Math.min(t+duration,audio.duration)-from/rate});
      if(seq!==checkVersion||selection!==target||file!==player.getAudioFile())return;
      if((player.getPlaybackSettings().offsets?.local||0)!==offset){reviewMessage.textContent='시작 위치가 바뀌었어요. 다시 확인해 주세요.';return;}
      if(found.error)throw new Error(found.error);
      reviewMessage.textContent=found.midi===null?'뚜렷한 음높이 후보가 없어요. 원곡을 직접 비교해 보세요.':
        found.midi===note.midi?'악보와 같은 음높이 후보가 나왔어요. 박자와 운지는 직접 확인해 주세요.':
        '후보 '+nameOf(found.midi)+' · 악보 '+nameOf(note.midi)+'. 원음과 가이드로 확인하세요. 악보는 바꾸지 않았어요.';
    }catch(error){if(seq===checkVersion)reviewMessage.textContent=error.message||'다른 음원 파일로 다시 확인해 주세요.';}
    finally{if(seq===checkVersion)reviewCheck.disabled=false;}
  });

  function stopPreview(){
    if(!preview)return;
    const {audio,url,timer}=preview;preview=null;
    clearTimeout(timer);audio.pause();audio.onloadedmetadata=null;audio.onended=null;audio.onerror=null;
    audio.removeAttribute('src');audio.load();URL.revokeObjectURL(url);
  }
  function previewFile(file,offset=0){
    if(!file||!selection)return;
    stopPreview();player.pause();
    const {score,level,bar,beat}=selection;
    const note=score.measures[bar-1].notes[level].find(n=>n.beat===beat);
    const quarter=60/score.bpm,gridTime=score.firstDownbeat+((bar-1)*score.meter[0]*4/score.meter[1]+beat)*quarter;
    const start=Math.max(0,(note.sourceStart??gridTime)+offset-.035);
    const length=Math.max(.23,Math.min(1.2,note.duration*quarter+.09));
    const audio=new Audio(),url=URL.createObjectURL(file);
    preview={audio,url,timer:null};
    audio.onended=stopPreview;audio.onerror=()=>{stopPreview();$('inspectorFeedback').textContent='이 음원 구간을 재생하지 못했어요.';};
    audio.onloadedmetadata=()=>{
      if(preview?.audio!==audio)return;
      audio.currentTime=Math.min(start,Math.max(0,audio.duration-.03));
      audio.play().then(()=>{if(preview?.audio===audio)preview.timer=setTimeout(stopPreview,length*1000);})
        .catch(()=>{if(preview?.audio===audio){stopPreview();$('inspectorFeedback').textContent='재생 버튼을 다시 눌러 주세요.';}});
    };
    audio.volume=Math.min(1,Math.max(0,(player.getState().songVolume??85)/100));
    audio.src=url;audio.preload='auto';
  }
  $('inspectStem').addEventListener('click',()=>previewFile(window.BassGenerator.getReviewStem()));
  $('inspectClip').addEventListener('click',()=>previewFile(player.getAudioFile(),player.getPlaybackSettings().offsets?.local||0));
  window.addEventListener('pagehide',stopPreview);
  function hideInspector(){
    stopPreview();clearNoteCheck();selection=null;$('noteInspector').hidden=true;$('inspectorFeedback').textContent='';
    for(const group of $('deskBars').querySelectorAll('[data-selected]'))group.removeAttribute('data-selected');
  }
  function inspect(bar,beat,feedback=''){
    const score=player.getScore(),state=player.getState();
    const notes=score.measures[bar-1]?.notes[state.level]||[];
    const n=notes.find(n=>n.type==='note'&&(beat==null||Math.abs(n.beat-beat)<1e-7));
    if(!n){hideInspector();message(bar+'마디에는 확인할 연주음이 없어요.');return;}
    stopPreview();clearNoteCheck();selection={bar,beat:n.beat,level:state.level,score};
    $('noteInspector').hidden=false;
    $('inspectorLocation').textContent=levels[state.level]+' · '+bar+'마디 '+beatOf(n.beat,score)+'박';
    $('inspectorTitle').textContent=nameOf(n.midi)+' · '+(score.tuning.length-n.string)+'번 줄 '+n.fret+'프렛';
    const reason=n.reviewed?'직접 확인한 음이에요.':n.reviewReason==='pitch_disagreement'?'음높이를 찾는 두 방법의 결과가 달라요. 원곡과 가이드의 옥타브를 비교해 보세요.':n.reviewReason==='grid_shift'?'실제 소리가 시작한 시각과 악보의 격자 사이에 차이가 있어요. 박자를 비교해 보세요.':player.needsPitchReview(n)?'음높이의 근거가 약한 음이에요. 원곡에서 같은 높이로 들리는지 확인해 보세요.':'원곡과 비교해 음높이를 확인할 수 있어요.';
    const onset=Number.isFinite(n.sourceStart)?' · 감지 시각 '+n.sourceStart.toFixed(2)+'초':'';
    $('inspectorReason').textContent=reason+onset;
    const select=$('inspectNoteSelect');select.replaceChildren();
    for(const entry of notes)if(entry.type==='note'){
      const op=document.createElement('option');op.value=entry.beat;op.textContent=beatOf(entry.beat,score)+'박 · '+nameOf(entry.midi);select.append(op);
    }
    select.value=n.beat;
    for(const button of $('noteInspector').querySelectorAll('[data-pitch-delta]')){
      const midi=n.midi+Number(button.dataset.pitchDelta);
      button.disabled=!score.tuning.some(open=>midi>=open&&midi<=open+24);
    }
    $('confirmPitch').disabled=n.reviewed===true;
    $('inspectStem').hidden=!window.BassGenerator.getReviewStem?.();
    $('inspectClip').hidden=!player.getAudioFile?.();
    $('inspectSource').disabled=!player.getAudioFile?.()&&!score.videoId;
    $('inspectSource').title=$('inspectSource').disabled?'원곡 파일을 먼저 연결해 주세요.':'선택한 마디를 원곡과 함께 재생';
    $('inspectorFeedback').textContent=feedback;
    for(const group of $('deskBars').querySelectorAll('[data-note-index]')){
      const same=Number(group.closest('button').dataset.bar)===bar&&notes[Number(group.dataset.noteIndex)]===n;
      if(same)group.setAttribute('data-selected','true');else group.removeAttribute('data-selected');
    }
  }
  $('inspectCurrent').addEventListener('click',()=>inspect(deskFirst,null));
  $('closeInspector').addEventListener('click',()=>{hideInspector();$('inspectCurrent').focus();});
  $('inspectNoteSelect').addEventListener('change',e=>{if(selection)inspect(selection.bar,Number(e.target.value));});
  $('inspectGuide').addEventListener('click',async()=>{
    if(!selection)return;
    const n=selection.score.measures[selection.bar-1].notes[selection.level].find(n=>n.beat===selection.beat);
    stopPreview();try{await player.auditionPitch(n.midi);if(player.getState().guideVolume===0)$('inspectorFeedback').textContent='가이드 볼륨을 올리면 이 음을 들을 수 있어요.';}
    catch(error){$('inspectorFeedback').textContent=error.message;}
  });
  $('inspectSource').addEventListener('click',()=>{
    if(!selection)return;
    const bar=selection.bar;stopPreview();
    player.pause();player.setLoopRange({startBar:bar,endBar:bar,enabled:true,seekToStart:true});
    $('songPlayBtn').click();
  });
  const applyCorrection=async delta=>{
    const target=selection;if(!target)return;
    try{
      const result=await window.BassGenerator.applyPitchReview(target,delta);
      const changed=delta?'음높이를 수정했어요.':'이 음을 확인했어요.';
      inspect(target.bar,target.beat,changed+(result.saved?' 내 보관함에 저장했어요.':result.auto?' 보관함 저장에 실패했어요. 악보 프로젝트로 내보낼 수 있어요.':' 저장하려면 보관함에 추가하세요.'));
    }catch(error){$('inspectorFeedback').textContent=error.message;}
  };
  for(const button of $('noteInspector').querySelectorAll('[data-pitch-delta]'))button.addEventListener('click',()=>applyCorrection(Number(button.dataset.pitchDelta)));
  $('confirmPitch').addEventListener('click',()=>applyCorrection(0));
  function renderDesk(score,state) {
    const first=Number($('firstNoteBtn').dataset.bar)||1;
    const cue=!state.playing && state.currentBar===1 && first>1 && !state.loop;
    const bar=cue?first:state.currentBar;
    const start=bar===score.measures.length?Math.max(1,bar-1):bar;
    if(deskState.score===score&&deskState.level===state.level&&deskState.start===start&&deskState.cue===cue&&deskState.fingers===state.showFingering&&deskState.playing===state.playing)return;
    deskState={score,level:state.level,start,cue,fingers:state.showFingering,playing:state.playing};
    deskFirst=start;
    const section=score.sections.find(s=>start>=s.startBar&&start<=s.endBar);
    $('deskSection').textContent=(section?.label||'')+'  /  '+levels[state.level];
    $('deskTitle').textContent=cue?'첫 연주 구간':'현재 연주 구간';
    $('deskStart').textContent=state.playing?'일시정지':'여기서 재생';
    const bars=$('deskBars');bars.replaceChildren();
    for(let i=start;i<=Math.min(start+1,score.measures.length);i++){
      const source=document.querySelector('.measure-card[data-bar="'+i+'"] svg');
      if(!source)continue;
      const button=document.createElement('button');button.type='button';button.dataset.bar=i;
      const title=document.createElement('span');title.textContent=i+'마디';button.append(title);
      const svg=source.cloneNode(true);
      svg.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'));
      svg.querySelectorAll('.playhead').forEach(el=>el.remove());
      button.append(svg);button.setAttribute('aria-label',i+'마디 선택');
      button.addEventListener('click',event=>{
        const group=event.target.closest?.('[data-note-index]');
        if(group){
          const n=score.measures[i-1].notes[state.level][Number(group.dataset.noteIndex)];
          if(n?.type==='note'){player.pause();player.seekNote(i,n.beat);inspect(i,n.beat);return;}
        }
        player.seekBar(i);
      });
      bars.append(button);
    }
  }
  $('deskStart').addEventListener('click',()=>{
    if(!player.getState().playing)player.seekBar(deskFirst);
    $('playBtn').click();
  });
  function render() {
    const score=player.getScore(), state=player.getState(), n=score.measures.length;
    if(state.playing&&preview)stopPreview();
    if(reviewAudioFile!==player.getAudioFile()){reviewAudioFile=player.getAudioFile();audioCache=null;audioCacheFile=null;clearNoteCheck();}
    if (score!==lastScore || state.level!==lastLevel) {
      if(selection)hideInspector();
      const key=keyFor(score);
      if(key!==storageKey){
        storageKey=key;pendingStart=null;message('');
        try { const rows=JSON.parse(localStorage.getItem(key)||'[]');
          saved=Array.isArray(rows)?rows.filter(r=>r && Number.isInteger(r.a)&&Number.isInteger(r.b)&&r.a>=1&&r.a<=r.b&&r.b<=n).slice(0,24):[];
        } catch(_){saved=[];}
        renderLoops();
      }
      if(lastScore!==score){
        const notes=score.measures.flatMap(m=>Object.values(m.notes).flat()).filter(n=>n.type!=='rest');
        const select=$('sessionStrings');select.value=score.tuning.length;
        for(const option of select.options){
          const inst=window.BassInstruments.instrument(Number(option.value));
          option.disabled=notes.some(n=>n.midi<inst.minMidi||n.midi>inst.maxMidi);
          option.textContent=option.value+'현'+(option.disabled?' (음역 밖)':'');
        }
      }
      reviewNotes=[];
      for(const m of score.measures)for(const n of m.notes[state.level])if(player.needsPitchReview(n))reviewNotes.push({bar:m.index,beat:n.beat,string:n.string,fret:n.fret});
      updatePriority();
      lastReview=-1;$('reviewPitch').hidden=!reviewNotes.length;
      $('reviewPitch').textContent='다시 들을 음 · '+reviewNotes.length;
      lastScore=score; lastLevel=state.level;
      draw(score,state.level);
      seek.max=n; $('mapEnd').textContent=n+'마디';
      const first=score.measures.find(bar=>bar.notes[state.level].some(note=>note.type!=='rest'));
      $('firstNoteBtn').disabled=!first; $('firstNoteBtn').dataset.bar=first?.index||'';
      $('mapReadout').textContent=levels[state.level]+' · '+n+'마디';
    }
    renderDesk(score,state);
    seek.value=state.currentBar;
    seek.setAttribute('aria-valuetext',state.currentBar+'마디');
    const fraction=Math.max(0,Math.min(1,(state.pos-score.firstDownbeat)/(n*score.meter[0]*4/score.meter[1]*60/score.bpm)));
    $('mapHead').style.left=(fraction*100)+'%';
    $('mapLoop').hidden=!state.loop;
    if(state.loop){
      $('mapLoop').style.left=((state.loopStart-1)/n*100)+'%';
      $('mapLoop').style.width=((state.loopEnd-state.loopStart+1)/n*100)+'%';
    }
    $('mapLoopOff').hidden=!state.loop&&pendingStart===null;
    $('setLoopA').setAttribute('aria-pressed',String(pendingStart!==null));
  }
  $('reviewPitch').addEventListener('click',()=>{
    if(!reviewNotes.length)return;
    const score=player.getScore(),state=player.getState();
    const barBeats=score.meter[0]*4/score.meter[1],position=(state.pos-score.firstDownbeat)*score.bpm/60;
    const startOf=entry=>(entry.bar-1)*barBeats+entry.beat;
    let idx=reviewNotes.findIndex((entry,i)=>startOf(entry)>=position-1e-6 && !(i===lastReview&&Math.abs(startOf(entry)-position)<1e-5));
    if(idx<0)idx=0;
    const note=reviewNotes[idx];lastReview=idx;
    player.pause();player.setLoopRange({startBar:note.bar,endBar:note.bar,enabled:true});
    player.seekNote(note.bar,note.beat);inspect(note.bar,note.beat);
    message(note.bar+'마디 · '+Number((1+note.beat*score.meter[1]/4).toFixed(2))+'박 · '+(score.tuning.length-note.string)+'번 줄 '+note.fret+'프렛. 재생하면 이 마디를 반복해요.');
  });
  $('sessionStrings').addEventListener('change',async event=>{
    const select=event.target;select.disabled=true;
    try{await window.BassGenerator.refinger(Number(select.value));}
    catch(error){message(error.message);}
    finally{select.value=player.getScore().tuning.length;select.disabled=false;}
  });
  $('sessionPlayMix').addEventListener('click',()=>{
    $('mixerDisclosure').open=true;
    $('songPlayBtn').click();
    $('mixerDisclosure').scrollIntoView({block:'center',behavior:'smooth'});
  });
  seek.addEventListener('input',()=>player.seekBar(Number(seek.value)));
  $('firstNoteBtn').addEventListener('click',()=>player.seekBar(Number($('firstNoteBtn').dataset.bar)));
  $('setLoopA').addEventListener('click',()=>{
    pendingStart=player.getState().currentBar;
    message('A는 '+pendingStart+'마디예요. 끝 마디를 고르고 B를 누르세요.'); render();
  });
  $('setLoopB').addEventListener('click',()=>{
    const state=player.getState(), a=pendingStart??(state.loop?state.loopStart:state.currentBar), b=state.currentBar;
    if(b<a){message('B는 '+a+'마디 이후로 선택해 주세요.');return;}
    pendingStart=null;player.setLoopRange({startBar:a,endBar:b,enabled:true,seekToStart:true});
    message(a+'–'+b+'마디 반복');render();
  });
  $('mapLoopOff').addEventListener('click',()=>{
    const state=player.getState();pendingStart=null;
    player.setLoopRange({startBar:state.loopStart,endBar:state.loopEnd,enabled:false});
    message('반복을 껐어요.');render();
  });
  $('markLoop').addEventListener('click',()=>{
    const state=player.getState();
    if(pendingStart!==null){message('B 끝을 지정한 뒤 저장하세요.');return;}
    const a=state.loop?state.loopStart:state.currentBar,b=state.loop?state.loopEnd:a;
    if(saved.some(r=>r.a===a&&r.b===b)){message('이미 저장한 구간이에요.');return;}
    if(saved.length>=24){message('곡당 24개까지 저장할 수 있어요.');return;}
    if(storeLoops([...saved,{a,b}]))message(a+'–'+b+'마디를 이 기기에 저장했어요.');
  });
  for(const button of document.querySelectorAll('[data-track]')){
    const key=button.dataset.track, item=catalog[key];
    if(!item)continue;
    button.textContent=item.file?'악보 열기':'채보 준비';
    $(key+'Status').textContent=item.label;
    button.addEventListener('click',()=>window.BassGenerator.openRelease(key));
  }
  let match=null;
  function matchLink(){
    let id='';
    try{id=window.BassGenerator.parseVideoId($('generatorYoutube').value);}catch(_){}
    match=Object.entries(catalog).find(([,item])=>item.videoId===id&&item.file);
    $('knownLink').hidden=!match;
    if(match)$('knownLinkText').textContent='곡집에 「'+match[1].title+'」 전체 악보가 있어요.';
  }
  $('generatorYoutube').addEventListener('input',matchLink);
  $('knownLinkOpen').addEventListener('click',()=>{if(match)window.BassGenerator.openRelease(match[0]);});
  window.addEventListener('bass-workspace-viewchange',matchLink);
  const redraw=()=>draw(player.getScore(),player.getState().level);
  if(window.ResizeObserver)new ResizeObserver(redraw).observe(track);
  else window.addEventListener('resize',redraw);
  window.addEventListener('bass-practice-state',render);
  window.addEventListener('bass-score-loaded',render);
  window.addEventListener('bass-workspace-viewchange',()=>requestAnimationFrame(redraw));
  render();
  // Each direct song link opens its matching published score on any device.
  const link=new URLSearchParams(location.search).get('song');
  const key=Object.hasOwn(catalog,link)?link:'iw';
  if((link||!location.hash)&&catalog[key]?.file)window.BassGenerator.openRelease(key,{initial:true});
})();
