// The overview draws the selected arrangement, so rests, note density and timing
// agree with the score and the transport. No audio recording is needed to draw it.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const player = window.BassPractice;
  const track = $('mapTrack'), canvas = $('noteMap'), seek = $('mapSeek');
  if (!player || !canvas || !track || !seek) return;
  const ctx = canvas.getContext('2d');
  let pendingStart = null, lastScore, lastLevel, lastLoopProject, storageKey, saved = [];
  const levels = {beginner:'초급',intermediate:'중급',advanced:'상급'};
  const catalog = window.BassRepertoire || {};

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
  let checkVersion=0, reviewAudioFile=null, reviewAudioOffset=null, worker=null, cancelRange=null;
  let audioCacheFile=null,audioCache=null;
  const batchRun=$('barReviewRun'),batchCancel=$('barReviewCancel'),batchRows=$('barReviewRows'),batchNotes=$('barReviewNotes');
  function setReviewBusy(busy){
    reviewCheck.disabled=busy;batchRun.disabled=busy;
    for(const button of batchRows.querySelectorAll('button'))button.disabled=busy;
    batchNotes.closest('fieldset').disabled=busy;batchCancel.hidden=!busy;
  }
  function clearNoteCheck(keepRows=false){
    checkVersion++;cancelRange?.();cancelRange=null;worker?.terminate();worker=null;
    setReviewBusy(false);
    if(keepRows!==true)batchRows.replaceChildren();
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
      const score=player.getScore(),beatsPerBar=score.meter[0]*4/score.meter[1];
      const seconds=Math.floor(score.firstDownbeat+((bar-1)*beatsPerBar+first.beat)*60/score.bpm);
      const time=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
      control.type='button';control.textContent=bar+'마디 · '+entries.length+'음 · '+time;
      control.addEventListener('click',()=>{
        inspect(bar,first.beat);
        $('inspectNoteSelect').focus();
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
      const w=new Worker(new URL('./review-range-worker.js?v=20261226b',document.baseURI));worker=w;
      const finish=(fn,value)=>{clearTimeout(timer);w.terminate();if(worker===w){worker=null;cancelRange=null;}fn(value);};
      const timer=setTimeout(()=>finish(reject,new Error('재분석이 지연됐어요. 다시 시도해 주세요.')),10000);
      cancelRange=()=>finish(resolve,{midi:null});
      w.onmessage=({data})=>finish(resolve,data);
      w.onerror=()=>finish(reject,new Error('이 구간을 재분석하지 못했어요.'));
      w.postMessage(payload,[payload.samples.buffer]);
    });
  }
  const reviewSource=$('reviewSource');
  const stemPicker=$('reviewStemInput'),stemStatus=$('reviewStemStatus');
  let linkedStem=null,stemVersion=0;
  function reviewStem(){
    if(linkedStem)return linkedStem.ready?linkedStem.file:null;
    return window.BassGenerator.getReviewStem?.();
  }
  function resetStem(){
    stemVersion++;linkedStem=null;stemPicker.value='';stemStatus.textContent='';
    $('inspectStem').hidden=!reviewStem();
  }
  stemPicker.addEventListener('change',async()=>{
    const file=stemPicker.files[0],original=player.getAudioFile();
    resetStem();clearNoteCheck();stopPreview();reviewSource.value='auto';
    if(!file)return;
    if(!original){stemStatus.textContent='먼저 연습실에서 원곡 파일을 연결해 주세요.';return;}
    const version=stemVersion;
    linkedStem={file,ready:false};
    $('inspectStem').hidden=true;
    stemStatus.textContent='원곡과 분리 파일의 길이를 확인하고 있어요.';
    try{
      const originalAudio=await loadReviewAudio(original);
      if(version!==stemVersion)return;
      const stemAudio=await loadReviewAudio(file);
      if(version!==stemVersion||original!==player.getAudioFile())return;
      const difference=Math.abs(stemAudio.duration-originalAudio.duration);
      if(difference>.35)throw new Error('두 파일의 길이가 '+difference.toFixed(2)+'초 달라요. 같은 시작과 끝으로 내보낸 파일을 선택해 주세요.');
      clearNoteCheck();linkedStem.ready=true;
      stemStatus.textContent=file.name+' · 길이 확인 완료. 두 파일을 듣고 같은 녹음과 시작 위치인지 확인해 주세요.';
      $('inspectStem').hidden=false;
    }catch(error){if(version===stemVersion)stemStatus.textContent='분리 파일 보류 · '+error.message;}
  });
  reviewSource.addEventListener('change',clearNoteCheck);
  reviewAligned?.addEventListener('change',()=>{
    if(!reviewAligned.checked){clearNoteCheck();}
  });
  async function runReview(batch){
    if(!selection)return;
    const file=player.getAudioFile();
    if(!file){reviewMessage.textContent='먼저 원곡 파일을 연결해 주세요. 영상 링크만으로는 확인할 수 없어요.';return;}
    if(!reviewAligned.checked){reviewMessage.textContent='같은 녹음인지 확인하고 시작 위치를 맞춘 뒤 체크해 주세요.';return;}
    let input;
    if(reviewSource.value==='solo')input={file,label:'직접 확인한 베이스 단독 파일'};
    else if(linkedStem){
      if(!linkedStem.ready){reviewMessage.textContent='후보 보류 · 분리 파일의 길이 확인 상태를 확인해 주세요.';return;}
      input={file:linkedStem.file,label:'다시 연결한 베이스 트랙'};
    }else input=window.BassGenerator.getReviewInput(file);
    if(!input){reviewMessage.textContent='후보 보류 · 혼합 원곡의 저음만으로 연주 악기를 구분할 수 없어요. 만들기에서 분리 트랙을 연결하거나 베이스 단독 녹음을 선택해 주세요.';return;}
    const target=selection,offset=player.getPlaybackSettings().offsets?.local||0;
    const notes=target.score.measures[target.bar-1].notes[target.level];
    const beats=batch?Array.from(batchNotes.querySelectorAll('input:checked'),el=>Number(el.value)):[target.beat];
    const targets=notes.filter(n=>n.type==='note'&&beats.includes(n.beat));
    if(!targets.length){reviewMessage.textContent='검사할 음을 하나 이상 선택해 주세요.';return;}
    const seq=++checkVersion;
    const current=()=>seq===checkVersion&&selection===target&&player.getAudioFile()===file&&
      (player.getPlaybackSettings().offsets?.local||0)===offset;
    setReviewBusy(true);batchRows.replaceChildren();reviewMessage.textContent='로컬 음원을 재분석하고 있어요…';
    try{
      const audio=await loadReviewAudio(input.file);
      for(const [i,note] of targets.entries()){
        if(!current())return;
        if(batch)reviewMessage.textContent=(i+1)+' / '+targets.length+'음 검사 중';
        let result;
        try{result=await checkAudioNote(audio,target,note,offset);}
        catch(error){if(!batch)throw error;result='후보 보류 · '+error.message;}
        if(!current())return;
        if(!batch){reviewMessage.textContent=input.label+' · '+result;return;}
        const row=document.createElement('li'),open=document.createElement('button');
        open.type='button';open.disabled=true;open.textContent=beatOf(note.beat,target.score)+'박 · '+nameOf(note.midi)+' 확인';
        open.addEventListener('click',()=>{
          inspect(target.bar,note.beat,'',true);
          reviewMessage.textContent=input.label+' · '+result;
          $('inspectNoteSelect').focus({preventScroll:true});
        });
        row.append(open,' '+result);batchRows.append(row);
      }
      reviewMessage.textContent=input.label+' · '+targets.length+'음 검사 완료';
    }catch(error){if(current())reviewMessage.textContent=error.message||'다른 음원 파일로 다시 확인해 주세요.';}
    finally{if(seq===checkVersion)setReviewBusy(false);}
  }
  reviewCheck.addEventListener('click',()=>runReview(false));
  batchRun.addEventListener('click',()=>runReview(true));
  batchCancel.addEventListener('click',()=>{
    clearNoteCheck();reviewMessage.textContent='검사를 취소했어요.';batchRun.focus({preventScroll:true});
  });
  async function checkAudioNote(audio,target,note,offset){
      const beat=60/target.score.bpm;
      const t=target.score.firstDownbeat+((target.bar-1)*target.score.meter[0]*4/target.score.meter[1]+note.beat)*beat+offset;
      const duration=beat*note.duration;
      if(!Number.isFinite(duration)||duration<=0)throw new Error('이 음의 길이를 확인하지 못했어요.');
      if(t<0||t>=audio.duration)throw new Error('선택한 음이 파일 범위를 벗어났어요. 원곡 시작 위치를 확인해 주세요.');
      const checkedEnd=t+Math.min(duration,1.5);
      if(checkedEnd>audio.duration+.001)throw new Error('음원 끝에서 검토 구간이 잘렸어요. 파일과 시작 위치를 확인해 주세요.');
      const rate=audio.sampleRate, from=Math.max(0,Math.floor((t-.22)*rate)), to=Math.min(audio.length,Math.ceil((t+Math.min(duration,1.5)+.24)*rate));
      const left=audio.getChannelData(0), right=audio.numberOfChannels>1?audio.getChannelData(1):null;
      const pick=right?BassAnalyzer.preferredBassChannel(left.subarray(from,to),right.subarray(from,to),rate):0;
      const samples=Float32Array.from(left.subarray(from,to),(v,i)=>pick===1?right[from+i]:pick===null?(v+right[from+i])*.5:v);
      const found=await queryPitch({samples,rate,strings:target.score.tuning.length,start:t-from/rate,end:Math.min(checkedEnd,audio.duration)-from/rate});
      if(found.midi===null&&!found.reason&&!found.error)return '';
      if(found.error)throw new Error(found.error);
      const holdMessage={
        'no-stable-pitch':'안정적으로 검출된 음이 없어요.',
        'multiple-pitches':'선택 구간 안에 서로 다른 음높이가 검출됐어요.',
        'short-coverage':'같은 음이 검출된 시간이 '+found.covered.toFixed(2)+'초로, 확인 구간 '+found.duration.toFixed(2)+'초의 65%에 미치지 못했어요.'
      };
      let result=found.midi===null?'후보 보류 · '+(holdMessage[found.reason]||'음높이를 확인하기 어려워요.')+' 원음을 들어 보세요.':
        found.midi===note.midi?'악보와 같은 음높이 후보가 나왔어요. 박자와 운지는 직접 확인해 주세요.':
        '후보 '+nameOf(found.midi)+' · 악보 '+nameOf(note.midi)+'. 원음과 가이드로 확인하세요. 악보는 바꾸지 않았어요.';
      if(found.midi!==null)result+=' · 확인한 '+found.duration.toFixed(2)+'초 중 같은 음 '+found.covered.toFixed(2)+'초';
      return result+' · 음원 '+t.toFixed(2)+'–'+checkedEnd.toFixed(2)+'초';
  }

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
  $('inspectStem').addEventListener('click',()=>previewFile(reviewStem(),player.getPlaybackSettings().offsets?.local||0));
  $('inspectClip').addEventListener('click',()=>previewFile(player.getAudioFile(),player.getPlaybackSettings().offsets?.local||0));
  window.addEventListener('pagehide',stopPreview);
  function hideInspector(){
    stopPreview();clearNoteCheck();selection=null;$('noteInspector').hidden=true;$('inspectorFeedback').textContent='';
    for(const group of $('deskBars').querySelectorAll('[data-selected]'))group.removeAttribute('data-selected');
  }
  function inspect(bar,beat,feedback='',keepRows=false){
    const score=player.getScore(),state=player.getState();
    const notes=score.measures[bar-1]?.notes[state.level]||[];
    const n=notes.find(n=>n.type==='note'&&(beat==null||Math.abs(n.beat-beat)<1e-7));
    if(!n){hideInspector();message(bar+'마디에는 확인할 연주음이 없어요.');return;}
    stopPreview();clearNoteCheck(keepRows);selection={bar,beat:n.beat,level:state.level,score};
    $('noteInspector').hidden=false;
    $('inspectorLocation').textContent=levels[state.level]+' · '+bar+'마디 '+beatOf(n.beat,score)+'박';
    $('inspectorTitle').textContent=nameOf(n.midi)+' · '+(score.tuning.length-n.string)+'번 줄 '+n.fret+'프렛';
    const reason=n.reviewed?'직접 확인한 음이에요.':n.reviewReason==='pitch_disagreement'?'음높이를 찾는 두 방법의 결과가 달라요. 원곡과 가이드의 옥타브를 비교해 보세요.':n.reviewReason==='grid_shift'?'실제 소리가 시작한 시각과 악보의 격자 사이에 차이가 있어요. 박자를 비교해 보세요.':player.needsPitchReview(n)?'음높이의 근거가 약한 음이에요. 원곡에서 같은 높이로 들리는지 확인해 보세요.':'원곡과 비교해 음높이를 확인할 수 있어요.';
    const onset=Number.isFinite(n.sourceStart)?' · 감지 시각 '+n.sourceStart.toFixed(2)+'초':'';
    const mixed=score.analysis?.mode==='mixed'&&!score.provenance?.source?.separation;
    $('inspectorReason').textContent=reason+onset+(mixed?' 빠른 합주 채보에서는 반주나 킥도 음으로 잡힐 수 있어요. 아래에 분리 베이스 파일을 연결해 확인하세요.':'');
    const select=$('inspectNoteSelect');select.replaceChildren();
    for(const entry of notes)if(entry.type==='note'){
      const op=document.createElement('option');op.value=entry.beat;op.textContent=beatOf(entry.beat,score)+'박 · '+nameOf(entry.midi);select.append(op);
    }
    const marked=notes.filter(entry=>player.needsPitchReview(entry)).slice(0,8);
    $('barReview').hidden=!marked.length;
    if(!keepRows){
      batchNotes.replaceChildren(...marked.map(entry=>{
        const label=document.createElement('label'),box=document.createElement('input');
        box.type='checkbox';box.value=entry.beat;box.checked=true;
        label.append(box,' '+beatOf(entry.beat,score)+'박 '+nameOf(entry.midi)+' ');return label;
      }));
    }
    select.value=n.beat;
    for(const button of $('noteInspector').querySelectorAll('[data-pitch-delta]')){
      const midi=n.midi+Number(button.dataset.pitchDelta);
      button.disabled=!score.tuning.some(open=>midi>=open&&midi<=open+24);
    }
    $('confirmPitch').disabled=n.reviewed===true;
    $('inspectStem').hidden=!reviewStem();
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
    const file=player.getAudioFile(),offset=player.getPlaybackSettings().offsets?.local||0;
    if(reviewAudioFile!==file||reviewAudioOffset!==offset){
      stopPreview();
      if(reviewAudioFile!==file){resetStem();reviewSource.value='auto';audioCache=null;audioCacheFile=null;}
      reviewAudioFile=file;reviewAudioOffset=offset;clearNoteCheck();
    }
    const project=player.getLoopProject();
    if(score!==lastScore||project!==lastLoopProject){
      lastLoopProject=project;
      storageKey=window.BassTabLibrary.loopKey(score,project?.id);
      pendingStart=null;message('');
      try{saved=window.BassTabLibrary.readLoops(score,project);}
      catch(_){saved=[];message('저장한 반복 구간을 읽지 못했어요.');}
      renderLoops();
    }
    if (score!==lastScore || state.level!==lastLevel) {
      if(selection)hideInspector();
      if(lastScore!==score){
        resetStem();reviewSource.value='auto';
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
    const next=lastReview<0?reviewNotes.findIndex(entry=>startOf(entry)>=position-1e-6):(lastReview+1)%reviewNotes.length;
    lastReview=Math.max(0,next);
    const note=reviewNotes[lastReview];
    inspect(note.bar,note.beat);
    $('inspectNoteSelect').focus();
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
