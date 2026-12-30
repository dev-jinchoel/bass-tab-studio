/* Audio -> editable bass TAB drafts, with an optional server link-audio input. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id), MAX_BYTES=80*1024*1024, MAX_SECONDS=480;
  const clone=value=>JSON.parse(JSON.stringify(value));
  const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const sampleScore=clone(window.BASS_SCORE);
  const repertoire=window.BassRepertoire||{};
  let activeRelease=null;
  const levels={beginner:'초급',intermediate:'중급',advanced:'상급'};
  let reviewInput=null;
  let selectedStem=null,reviewStemFile=null,inheritedVideo=null,inheritedMode=null;
  let selectedFile=null, projectFile=null, analysis=null, activeOptions=null, active=false;
  let worker=null, workerReject=null, workerTimer=null, metadataCancel=null, job=0, decodingContext=null, savedProject=null, activeProjectId=null, libraryRows=[], lastTrashedId=null;
  let inputSource='file',youtubeSource=null,pendingYoutubeOptions=null,automaticTitle='',captureMode='full';
  let linkAbortController=null,linkAudioSource=null,acquisitionMethod='tab';
  const serviceConfiguration=window.BassLinkAudioSource?.configuration(window.BASS_SERVICE_CONFIG?.linkAudioBaseUrl)||{configured:false,error:window.BASS_SERVICE_CONFIG?.linkAudioBaseUrl?'링크 자동 분석 모듈을 불러오지 못했어요.':''};
  if(serviceConfiguration.configured){try{linkAudioSource=window.BassLinkAudioSource.create({baseUrl:serviceConfiguration.baseUrl});acquisitionMethod='server';inputSource='youtube';}catch(error){serviceConfiguration.error=error.message;}}
  const derivedTiming={generatorBpm:null,generatorStart:null};
  const subscribers=new Set(),editUndo=[],editRedo=[],MAX_EDIT_HISTORY=30,MAX_HISTORY_CHARS=4*1024*1024;
  let activityMessage='',activityProgress=null;
  function noteNeedsReview(note,score){
    if(window.BassPractice.needsPitchReview)return window.BassPractice.needsPitchReview(note,score);
    return note.type==='note'&&!note.edited&&!note.reviewed&&!note.tieFromPrevious&&
      (Boolean(note.reviewReason)||Number.isFinite(note.confidence)&&note.confidence<.92);
  }
  function reviewBars(score=window.BassPractice.getScore(),level=$('editorLevel').value||'beginner'){
    return score.measures.filter(m=>(m.notes[level]||[]).some(n=>noteNeedsReview(n,score)||
      (m.tip&&!Number.isFinite(n.confidence)&&n.type==='note'&&!n.edited&&!n.reviewed))).map(m=>m.index);
  }
  function getLibraryState(){return {rows:clone(libraryRows),activeId:activeProjectId,busy:active};}
  function getActivityState(){return {active,message:activityMessage,progress:activityProgress};}
  function getEditorState(){const score=window.BassPractice.getScore(),level=$('editorLevel').value||'beginner';return {busy:active,canUndo:!active&&editUndo.length>0,canRedo:!active&&editRedo.length>0,undoCount:editUndo.length,redoCount:editRedo.length,level,bar:Number($('editorBar').value)||1,reviewBars:reviewBars(score,level)};}
  function notify(kind){
    const detail=kind==='library'?getLibraryState():kind==='editor'?getEditorState():getActivityState();
    for(const listener of subscribers){try{listener({type:kind,...detail});}catch(_){}}
    if(typeof CustomEvent==='function')window.dispatchEvent?.(new CustomEvent(kind==='library'?'bass-library-changed':kind==='editor'?'bass-editor-changed':'bass-generation-state',{detail}));
  }
  function openPractice(){if(typeof CustomEvent==='function')window.dispatchEvent?.(new CustomEvent('bass-open-workspace',{detail:{view:'practice'}}));}
  let beforeManualEdit=null;
  function resetEditHistory(){editUndo.length=0;editRedo.length=0;notify('editor');}
  function rememberEdit(before,after,level,bar){
    const changes=[];
    before.measures.forEach((measure,index)=>{for(const key of Object.keys(levels)){const a=measure.notes[key],b=after.measures[index].notes[key];if(JSON.stringify(a)!==JSON.stringify(b))changes.push({bar:index+1,level:key,before:clone(a),after:clone(b)});}});
    if(!changes.length)return false;
    beforeManualEdit??=clone(before);
    const metadata=value=>({levels:clone(value.levels),physicalGuidance:value.physicalGuidance?clone(value.physicalGuidance):null});
    const entry={level,bar,changes,beforeMeta:metadata(before),afterMeta:metadata(after)};entry.size=JSON.stringify(entry).length;
    editRedo.length=0;editUndo.push(entry);
    while(editUndo.length>MAX_EDIT_HISTORY||editUndo.reduce((sum,item)=>sum+item.size,0)>MAX_HISTORY_CHARS)editUndo.shift();
    return true;
  }
  async function applyEditHistory(direction){
    if(active)return false;
    const from=direction==='undo'?editUndo:editRedo,to=direction==='undo'?editRedo:editUndo,entry=from.at(-1);if(!entry)return false;
    projectBusy(direction==='undo'?'마디 수정을 되돌리는 중…':'마디 수정을 다시 적용하는 중…');
    try{
      const score=clone(window.BassPractice.getScore()),playback=window.BassPractice.getPlaybackSettings?.();
      for(const change of entry.changes){if(!score.measures[change.bar-1]?.notes[change.level])throw new Error('이 악보에는 되돌릴 마디가 없어요.');score.measures[change.bar-1].notes[change.level]=clone(change[direction==='undo'?'before':'after']);}
      const metadata=entry[direction==='undo'?'beforeMeta':'afterMeta'];score.levels=clone(metadata.levels);if(metadata.physicalGuidance)score.physicalGuidance=clone(metadata.physicalGuidance);else delete score.physicalGuidance;
      await window.BassPractice.loadScore(score,{keepAudio:true,level:entry.level,playback});
      from.pop();to.push(entry);
      showResult();$('editorLevel').value=entry.level;$('editorBar').value=entry.bar;renderEditor();window.BassPractice.seekBar(entry.bar);
      $('editorStatus').textContent=levels[entry.level]+' '+entry.bar+'마디 수정을 '+(direction==='undo'?'되돌렸어요.':'다시 적용했어요.');
      await persist();return true;
    }catch(error){$('editorStatus').textContent=error.message||'수정 기록을 적용하지 못했어요.';return false;}
    finally{busy(false);}
  }
  function nextReviewBar(){
    if(active)return null;
    const bars=reviewBars(),current=Number($('editorBar').value)||0;if(!bars.length){$('editorStatus').textContent='자동 표시된 검토 마디가 없어요. 이것이 채보의 정확성을 보장하지는 않으므로 원곡과 비교해 주세요.';return null;}
    const bar=bars.find(value=>value>current)||bars[0];$('editorBar').value=bar;renderEditor();window.BassPractice.pause();window.BassPractice.seekBar(bar);
    $('editorStatus').textContent=bar+'마디를 원곡과 비교해 주세요. 검토 표시는 음정 정확도 점수가 아닙니다.';return bar;
  }

  function clearDerivedTiming(){for(const id of Object.keys(derivedTiming)){if(derivedTiming[id]!==null&&$(id).value===derivedTiming[id])$(id).value='';derivedTiming[id]=null;}}

  function captureButtonLabel(){return inputSource==='youtube'?(acquisitionMethod==='server'?(captureMode==='range'?'선택 구간 자동 분석':'전체 곡 자동 분석'):(captureMode==='range'?'선택 구간 타브 만들기':'전체 곡 타브 만들기')):'3가지 난이도로 타브 만들기';}
  function renderAcquisition(){
    const server=acquisitionMethod==='server',put=(id,value)=>{if($(id))$(id).textContent=value;};
    if($('youtubeAcquisitionChoice'))$('youtubeAcquisitionChoice').hidden=inputSource!=='youtube';
    $('youtubeAutomaticBtn')?.setAttribute('aria-pressed',String(server));
    $('youtubeTabBtn')?.setAttribute('aria-pressed',String(!server));
    if($('youtubeAutomaticBtn'))$('youtubeAutomaticBtn').disabled=active||!linkAudioSource;
    if($('youtubeTabBtn'))$('youtubeTabBtn').disabled=active;
    put('youtubeServiceStatus',serviceConfiguration.error||(!linkAudioSource?'링크 자동 분석 서버가 아직 연결되지 않았어요. 현재 탭 소리 방식은 공유와 실제 재생이 필요해요.':'링크 자동 분석 서버가 설정되어 있어요. 생성할 때 연결 상태를 확인해요.'));
    put('youtubeSourceHeading',server?'링크를 넣으면, 재생 없이 준비해요.':'탭의 소리로 타브를 만들어요.');
    put('youtubeSourceDescription',server?'전체 곡 또는 선택 구간의 음원을 서버에서 준비하고 이 기기에서 타브를 분석해요.':'소리 공유를 허용한 뒤 선택한 범위를 실제로 재생하며 받아요.');
    put('youtubeSourceMeta',server?'화면·오디오 공유 없이 진행 · 한 번에 최대 8분':'탭 오디오 공유 승인 필요 · 곡 길이만큼 재생 · 최대 8분');
    put('youtubeInputHelp',inputSource==='file'?'음원 파일을 분석해요. 유튜브 링크를 함께 넣으면 원곡 영상과도 연습할 수 있어요.':server?'영상 링크를 서버로 보내 음원을 준비해요. 소리를 틀거나 탭을 공유할 필요가 없어요.':'탭 소리 방식이에요. 공유를 허용하고 선택한 구간을 재생하는 시간이 필요해요.');
  }
  function captureClock(value){const ticks=Math.round(Math.max(0,Number(value)||0)*100),minutes=Math.floor(ticks/6000),rest=(ticks%6000)/100;return minutes+':'+String(rest.toFixed(rest%1?2:0)).padStart(rest%1?5:2,'0');}
  function parseCaptureTime(value,label){
    const text=String(value??'').trim();
    if(!text)throw new Error(`${label}을 입력해 주세요. 예: 0:45 또는 45초는 45`);
    if(!/^(?:\d{1,5}(?:\.\d{1,2})?|\d{1,4}:[0-5]\d(?:\.\d{1,2})?)$/.test(text))throw new Error(`${label}은 분:초 또는 초로 입력해 주세요. 예: 1:30 또는 90`);
    const parts=text.split(':'),seconds=parts.length===2?Number(parts[0])*60+Number(parts[1]):Number(parts[0]);
    if(!Number.isFinite(seconds)||seconds<0||seconds>86400)throw new Error(`${label}은 0초부터 24시간 사이로 입력해 주세요.`);
    return seconds;
  }
  function readCaptureRange(){
    if(captureMode!=='range')return {captureMode:'full'};
    const rangeStart=parseCaptureTime($('youtubeRangeStart')?.value,'시작 시간'),rangeEnd=parseCaptureTime($('youtubeRangeEnd')?.value,'끝 시간');
    if(rangeEnd<=rangeStart)throw new Error('끝 시간은 시작 시간보다 뒤로 정해 주세요.');
    if(rangeEnd-rangeStart<1)throw new Error('분석 구간을 1초 이상으로 정해 주세요.');
    if(rangeEnd-rangeStart>MAX_SECONDS)throw new Error('한 번에 분석할 수 있는 구간은 8분까지예요. 끝 시간을 줄여 주세요.');
    return {captureMode:'range',rangeStart,rangeEnd};
  }
  function renderCaptureRange(){
    $('youtubeFullBtn')?.setAttribute('aria-pressed',String(captureMode==='full'));
    $('youtubePartialBtn')?.setAttribute('aria-pressed',String(captureMode==='range'));
    $('youtubePartialBtn')?.setAttribute('aria-expanded',String(captureMode==='range'));
    if($('youtubeRangeFields'))$('youtubeRangeFields').hidden=captureMode!=='range';
    if($('youtubeRangeSetup'))$('youtubeRangeSetup').hidden=inputSource!=='youtube';
    if($('youtubeRangeHelp')){
      if(captureMode==='full')$('youtubeRangeHelp').textContent='영상의 0:00부터 끝까지 자동으로 진행해요. 8분보다 긴 영상은 일부분만 만들기를 선택해 주세요.';
      else{try{const range=readCaptureRange();$('youtubeRangeHelp').textContent=`${captureClock(range.rangeStart)}부터 ${captureClock(range.rangeEnd)}까지 · ${captureClock(range.rangeEnd-range.rangeStart)} 분량을 분석해요.`;}catch(_){$('youtubeRangeHelp').textContent='원본 영상의 시작·끝 시간을 정해 주세요. 분:초(0:45) 또는 초(45)로 입력할 수 있어요. 최대 8분 구간까지 지원해요.';}}
    }
    if(!active)$('generateTabBtn').textContent=captureButtonLabel();
  }

  function status(message,kind='idle'){$('separationRecovery').hidden=true;$('generationStatus').textContent=message;$('generationStatus').dataset.state=kind;activityMessage=message;notify('activity');}
  function busy(value){
    active=value;if(value)activityProgress=null;
    for(const id of ['generateTabBtn','generatorGrid','generatorPrecision','bassStemInput','clearStem','tapGridTempo','halveGridTempo','doubleGridTempo','demoAudioBtn','sampleSongBtn','resumeProjectBtn','projectImportInput','generatorAudioInput','generatorTitle','generatorYoutube','generatorBpm','generatorMeter','generatorStart','generatorMode','rebuildScoreBtn','saveMeasureBtn','listenEditorBarBtn','editorLevel','editorBar','exportProjectBtn','generatorStrings','generatorPlayStyle','generatorHandSpan','savedTabSelect','loadSavedTabBtn','saveTabBtn','saveTabCopyBtn','savedTabName','exportLibraryBtn','importLibraryInput','rememberAudio','deleteSavedTabBtn','undoDeleteTabBtn','youtubeSourceBtn','fileSourceBtn','youtubeFullBtn','youtubePartialBtn','youtubeRangeStart','youtubeRangeEnd'])if($(id))$(id).disabled=value;
    if(!value)$('rebuildScoreBtn').disabled=!analysis||!!(selectedFile&&selectedFile!==projectFile);
    $('cancelGenerationBtn').hidden=!value;$('generationProgressWrap').hidden=!value;
    $('generateTabBtn').textContent=value?'소리를 준비하고 분석하고 있어요…':captureButtonLabel();
    renderAcquisition();renderPrecision();notify('activity');notify('library');notify('editor');
  }
  function setInputSource(mode){
    if(mode==='youtube'&&inputSource==='file'&&automaticTitle&&$('generatorTitle').value===automaticTitle){$('generatorTitle').value='';automaticTitle='';}
    inputSource=mode==='file'?'file':'youtube';
    $('youtubeSourceBtn')?.setAttribute('aria-pressed',String(inputSource==='youtube'));
    $('fileSourceBtn')?.setAttribute('aria-pressed',String(inputSource==='file'));
    if($('youtubeSourceIntro'))$('youtubeSourceIntro').hidden=inputSource!=='youtube';
    $('audioDropZone').hidden=inputSource!=='file';
    const inputs=$('audioDropZone').closest('.builder-inputs');
    const next=inputSource==='file'?$('generatorYoutube').closest('.lead-url'):$('precisionSetup');
    if(inputs && next && inputs.nextElementSibling!==next)next.before(inputs);
    if($('stemSetup'))$('stemSetup').hidden=inputSource!=='file';
    if($('precisionSetup'))$('precisionSetup').hidden=false;renderPrecision();
    if($('youtubeInputLabel'))$('youtubeInputLabel').textContent=inputSource==='youtube'?'분석할 영상 주소':'함께 재생할 영상 · 선택';
    renderAcquisition();
    renderCaptureRange();
  }
  function projectBusy(label){busy(true);$('cancelGenerationBtn').hidden=true;$('generationProgressWrap').hidden=true;$('generateTabBtn').textContent=label;}
  function progress(value,message){activityProgress=Number.isFinite(value)?Math.max(0,Math.min(1,value)):null;activityMessage=message;notify('activity');if(Number.isFinite(value))$('generationProgress').value=Math.round(value*100);else $('generationProgress').removeAttribute?.('value');$('generationProgressText').textContent=message;}
  function videoId(value){
    const input=value.trim();if(!input)return '';
    let url;try{url=new URL(input);}catch(_){throw new Error('유튜브 주소를 확인해 주세요. https://youtu.be/… 형태로 넣어주세요.');}
    if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw new Error('올바른 유튜브 주소를 넣어주세요.');
    const host=url.hostname.toLowerCase();let id='';
    if(host==='youtu.be')id=url.pathname.split('/').filter(Boolean)[0]||'';
    else if(['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com','youtube-nocookie.com','www.youtube-nocookie.com'].includes(host)){
      const parts=url.pathname.split('/').filter(Boolean);
      if(parts[0]==='watch')id=url.searchParams.get('v')||'';
      else if(['embed','shorts','live'].includes(parts[0]))id=parts[1]||'';
    }
    if(!/^[A-Za-z0-9_-]{11}$/.test(id))throw new Error('동영상 한 곡의 유튜브 링크를 넣어주세요. 채널·재생목록 주소는 지원하지 않아요.');
    return id;
  }
  function numberInput(id,min,max,label){const value=$(id).value.trim();if(!value)return null;const n=Number(value);if(!Number.isFinite(n)||n<min||n>max)throw new Error(`${label}은 ${min}–${max} 사이로 입력해 주세요.`);return n;}
  function readOptions({includeCaptureRange=false}={}){
    return {title:$('generatorTitle').value.trim().slice(0,80)||(inputSource==='file'?selectedFile:null)?.name.replace(/\.[^.]+$/,'').slice(0,80)||'내 베이스 연습곡',
      videoId:videoId($('generatorYoutube').value),bpm:numberInput('generatorBpm',40,240,'BPM'),firstDownbeat:numberInput('generatorStart',0,479,'첫 마디 시작'),
      rhythmGrid:$('generatorGrid')?.value||'straight',meter:$('generatorMeter').value.split('/').map(Number),mode:$('generatorMode').value,
      stringCount:[4,5,6].includes(Number($('generatorStrings')?.value))?Number($('generatorStrings').value):4,
      playStyle:$('generatorPlayStyle')?.value==='slap'?'slap':'fingerstyle',handSpan:$('generatorHandSpan')?.value==='standard'?'standard':'compact',
      ...(includeCaptureRange&&inputSource==='youtube'?readCaptureRange():{})};
  }
  function showOptions(options){
    automaticTitle=String(options.title||'').slice(0,80);$('generatorTitle').value=automaticTitle;
    $('generatorYoutube').value=options.videoId?`https://www.youtube.com/watch?v=${options.videoId}`:'';
    $('generatorBpm').value=options.bpm??'';$('generatorStart').value=options.firstDownbeat??'';
    inheritedVideo=$('generatorYoutube').value;inheritedMode=options.mode==='bass'?'bass':'mixed';
    derivedTiming.generatorBpm=$('generatorBpm').value;derivedTiming.generatorStart=$('generatorStart').value;
    $('generatorMeter').value=(options.meter||[4,4]).join('/');$('generatorMode').value=options.mode==='bass'?'bass':'mixed';
    if($('generatorGrid'))$('generatorGrid').value=options.rhythmGrid||'auto';
    if($('generatorStrings'))$('generatorStrings').value=options.stringCount||4;
    if($('generatorPlayStyle'))$('generatorPlayStyle').value=options.playStyle==='slap'?'slap':'fingerstyle';
    if($('generatorHandSpan'))$('generatorHandSpan').value=options.handSpan==='standard'?'standard':'compact';
    if(options.captureMode){captureMode=options.captureMode==='range'?'range':'full';if($('youtubeRangeStart'))$('youtubeRangeStart').value=Number.isFinite(options.rangeStart)?captureClock(options.rangeStart):'0:00';if($('youtubeRangeEnd'))$('youtubeRangeEnd').value=Number.isFinite(options.rangeEnd)?captureClock(options.rangeEnd):'';renderCaptureRange();}
  }
  function setStem(file){
    const valid=file&&file.size>0&&file.size<=MAX_BYTES&&(/^(audio)\//.test(file.type)||/\.(wav|flac|mp3|m4a|aac|ogg|webm|opus)$/i.test(file.name));
    selectedStem=valid?file:null;renderPrecision();
    if(!selectedStem&&$('bassStemInput'))$('bassStemInput').value='';
    if($('clearStem'))$('clearStem').hidden=!selectedStem;
    if($('stemStatus'))$('stemStatus').textContent=selectedStem?file.name+' · 채보에 사용':file?'80 MB 이하의 오디오 파일을 선택해 주세요.':'두 파일의 시작 위치와 길이를 맞춰 주세요.';
  }
  function chooseFile(file){
    if(!file)return;
    const rejectFile=message=>{selectedFile=null;$('generatorAudioInput').value='';$('generatorFileInfo').textContent='분석할 음원 파일을 다시 선택해 주세요.';status(message,'error');};
    if(file.size>MAX_BYTES){rejectFile('파일이 80 MB를 넘어요. 길이가 짧은 음원이나 압축한 파일을 선택해 주세요.');return;}
    if(!file.size){rejectFile('비어 있는 파일이에요. 다른 음원을 선택해 주세요.');return;}
    if(!file.type.startsWith('audio/')&&!/\.(mp3|wav|m4a|aac|ogg|flac|webm|opus)$/i.test(file.name)){rejectFile('오디오 파일을 선택해 주세요. MP3, WAV, M4A 등을 사용할 수 있어요.');return;}
    if(selectedFile!==file){
      setStem(null);
      if(inheritedVideo!==null&&$('generatorYoutube').value===inheritedVideo){$('generatorYoutube').value='';inheritedVideo=null;}
      if(inheritedMode!==null&&$('generatorMode').value===inheritedMode){$('generatorMode').value='mixed';inheritedMode=null;}
    }
    clearDerivedTiming();selectedFile=file;setInputSource('file');
    $('rebuildScoreBtn').disabled=!!analysis&&selectedFile!==projectFile;
    let linked='';try{linked=videoId($('generatorYoutube').value);}catch(_){}
    const linkedTrack=Object.values(repertoire).find(track=>track.videoId===linked);
    if(!$('generatorTitle').value.trim()||$('generatorTitle').value===automaticTitle){
      automaticTitle=linkedTrack?.title||file.name.replace(/\.[^.]+$/,'').slice(0,80);$('generatorTitle').value=automaticTitle;
    }
    $('generatorFileInfo').textContent=`${file.name} · ${(file.size/1024/1024).toFixed(1)} MB · 분석 준비`;
    status('음원을 선택했어요. 박자를 확인하고 타브 만들기를 눌러주세요.');
  }
  function cancel(){
    linkAbortController?.abort();linkAbortController=null;
    pendingYoutubeOptions=null;youtubeSource?.cancel();window.BassPractice.setInputCaptureActive?.(false);
    if($('scorePendingNotice'))$('scorePendingNotice').hidden=true;
    job++;worker?.terminate();worker=null;clearTimeout(workerTimer);workerTimer=null;
    metadataCancel?.();metadataCancel=null;
    workerReject?.(new Error('분석 취소'));workerReject=null;busy(false);
    if(decodingContext?.close)decodingContext.close().catch(()=>{});
    decodingContext=null;status('소리 연결과 분석을 취소했어요. 링크나 파일로 다시 시작할 수 있어요.');
  }
  function checkDuration(file){
    return new Promise((resolve,reject)=>{
      const media=new Audio(),url=URL.createObjectURL(file);let timeout,finished=false;
      const finish=(error,duration)=>{
        if(finished)return;finished=true;clearTimeout(timeout);metadataCancel=null;
        media.onloadedmetadata=null;media.onerror=null;media.removeAttribute('src');media.load();URL.revokeObjectURL(url);
        if(error)reject(error);else resolve(duration);
      };
      metadataCancel=()=>finish(new Error('분석 취소'));
      timeout=setTimeout(()=>finish(new Error('음원 길이를 확인하지 못했어요. MP3 또는 WAV 파일로 다시 선택해 주세요.')),15000);
      media.preload='metadata';
      media.onloadedmetadata=()=>{
        if(!Number.isFinite(media.duration)||media.duration<1)finish(new Error('음원 길이를 확인하지 못했어요. 1초 이상의 MP3 또는 WAV 파일을 선택해 주세요.'));
        else if(media.duration>MAX_SECONDS)finish(new Error('8분보다 긴 음원이에요. 연습할 구간을 8분 이내로 나눈 파일을 선택해 주세요.'));
        else finish(null,media.duration);
      };
      media.onerror=()=>finish(new Error('이 음원을 읽지 못했어요. 재생 가능한 MP3 또는 WAV 파일로 다시 선택해 주세요.'));
      media.src=url;
    });
  }
  async function decodeFile(file,request,{stereo=false}={}){
    await checkDuration(file);if(request!==job)return null;
    const OAC=window.OfflineAudioContext||window.webkitOfflineAudioContext;
    const AC=window.AudioContext||window.webkitAudioContext;
    if(!OAC&&!AC)throw new Error('이 브라우저는 음원 분석을 지원하지 않아요. Chrome 또는 Safari에서 열어주세요.');
    const rate=stereo?44100:22050;
    decodingContext=OAC?new OAC(1,1,rate):new AC({sampleRate:rate});
    const decodeCtx=decodingContext;let timeout;
    try{
      const bytes=await file.arrayBuffer();if(request!==job)return null;
      const decoded=await Promise.race([decodeCtx.decodeAudioData(bytes),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error('음원을 읽는 데 너무 오래 걸려요. 더 짧은 MP3나 WAV 파일로 다시 시도해 주세요.')),45000);})]);
      if(request!==job)return null;
      if(decoded.duration>MAX_SECONDS)throw new Error('8분보다 긴 음원이에요. 연습할 구간을 8분 이내로 나눈 파일을 선택해 주세요.');
      if(decoded.duration<1)throw new Error('1초 이상의 음원을 선택해 주세요.');
      const preferred=decoded.numberOfChannels===2?window.BassAnalyzer.preferredBassChannel(decoded.getChannelData(0),decoded.getChannelData(1),decoded.sampleRate):null;
      if(stereo){
        if(decoded.sampleRate!==44100)throw new Error('이 기기는 AI 분리에 필요한 44.1 kHz 스테레오 입력을 지원하지 않아요. 빠른 채보 또는 분리 파일을 사용해 주세요.');
        const left=decoded.getChannelData(preferred??0).slice();
        const right=preferred===null&&decoded.numberOfChannels>1?decoded.getChannelData(1).slice():null;
        // A compact original-mix reference retains attacks for beat estimation.
        const timing=new Float32Array(Math.ceil(left.length/4));
        for(let i=0;i<timing.length;i++){
          let sum=0,n=0;
          for(let j=i*4;j<Math.min(left.length,i*4+4);j++){sum+=right?(left[j]+right[j])*.5:left[j];n++;}
          timing[i]=sum/n;
        }
        return {left,right,duration:decoded.duration,timingAudio:{samples:timing,sampleRate:11025}};
      }
      if(preferred!==null)return {samples:decoded.getChannelData(preferred).slice(),sampleRate:decoded.sampleRate,duration:decoded.duration};
      const mono=new Float32Array(decoded.length);
      for(let c=0;c<decoded.numberOfChannels;c++){
        const channel=decoded.getChannelData(c);
        for(let i=0;i<mono.length;i++)mono[i]+=channel[i]/decoded.numberOfChannels;
      }
      return {samples:mono,sampleRate:decoded.sampleRate,duration:decoded.duration};
    }catch(error){
      if(error.name==='EncodingError'||error.name==='NotSupportedError')throw new Error('이 음원을 읽지 못했어요. 재생 가능한 MP3 또는 WAV 파일로 다시 선택해 주세요.');
      throw error;
    }finally{clearTimeout(timeout);if(decodeCtx.close)decodeCtx.close().catch(()=>{});if(decodingContext===decodeCtx)decodingContext=null;}
  }
  function finishGeneration(request){
    if(request!==job)return;
    if($('scorePendingNotice'))$('scorePendingNotice').hidden=true;
    worker?.terminate();worker=null;clearTimeout(workerTimer);workerTimer=null;workerReject=null;
    window.BassPractice.setInputCaptureActive?.(false);busy(false);
  }
  function isolateInBrowser(audio,request){
    return new Promise((resolve,reject)=>{
      const armTimeout=(progressFraction=0)=>{
        clearTimeout(workerTimer);
        const preparing=progressFraction<.30;
        workerTimer=setTimeout(()=>reject(new Error(preparing?'분리 실행 파일 또는 모델을 준비하는 동안 응답이 멈췄어요.':'분리 작업에서 진행 응답을 받지 못했어요.')),preparing?60000:10*60*1000);
      };
      workerReject=reject;armTimeout();
      worker=new Worker(new URL('./stem-worker.mjs?v=20261204-accuracy5',document.baseURI),{type:'module'});
      worker.onmessage=e=>{
        const msg=e.data;if(request!==job||msg.id!==request)return;
        if(msg.type==='progress'){armTimeout(msg.progress);progress(.05+.58*msg.progress,msg.stage);}
        else if(msg.type==='error')reject(new Error(msg.message));
        else if(msg.type==='stem')resolve({samples:msg.samples,sampleRate:msg.sampleRate,duration:audio.duration});
      };
      worker.onerror=()=>reject(new Error('AI 모델을 실행하지 못했어요. 네트워크 연결을 확인하거나 빠른 채보·분리 파일을 선택해 주세요.'));
      const transfer=[audio.left.buffer];if(audio.right)transfer.push(audio.right.buffer);
      worker.postMessage({id:request,left:audio.left,right:audio.right},transfer);
    }).catch(error=>{
      if(request===job){
        error.separationFailed=true;
        if(/dynamically imported module|failed to fetch|networkerror/i.test(error.message)){
          throw Object.assign(new Error('AI 분리에 필요한 실행 파일이나 모델을 불러오지 못했어요. 네트워크 연결을 확인해 주세요.'),{separationFailed:true});
        }
      }
      throw error;
    }).finally(()=>{if(request===job){worker?.terminate();worker=null;clearTimeout(workerTimer);workerReject=null;}});
  }
  async function analyzeAudio(audio,file,options,request,source={}){
    if(request!==job||!audio)return;
    if(options.firstDownbeat!==null&&options.firstDownbeat>=audio.duration)throw new Error('첫 마디 시작 위치가 음원 길이보다 길어요. 시작 시간을 줄여주세요.');
    const progressStart=source.separation==='browser-ai'?.65:.07;
    $('generationProgressWrap').hidden=false;progress(progressStart,'받은 소리의 저음을 분석하고 있어요');
    const result=await new Promise((resolve,reject)=>{
      workerReject=reject;
      workerTimer=setTimeout(()=>reject(new Error('분석 시간이 길어지고 있어요. 더 짧은 구간으로 나누어 다시 시도해 주세요.')),180000);
      worker=new Worker(new URL('./audio-analysis-worker.js?v=20261226e',document.baseURI));
      worker.onmessage=e=>{
        if(request!==job)return;
        const data=e.data;if(data.id!==request)return;
        if(data.type==='progress')progress(progressStart+(.95-progressStart)*Math.max(0,Math.min(1,data.progress)),data.stage||'저음과 박자 분석 중');
        if(data.type==='error')reject(new Error(data.message||'음원을 분석하지 못했어요.'));
        if(data.type==='result')resolve(data);
      };
      worker.onerror=()=>reject(new Error('분석 도중 문제가 생겼어요. 더 짧은 구간으로 다시 시도해 주세요.'));
      const message={id:request,type:'analyze',samples:audio.samples,sampleRate:audio.sampleRate,options};
      const buffers=[audio.samples.buffer];
      if(source.timingAudio){
        message.timingSamples=source.timingAudio.samples;message.timingRate=source.timingAudio.sampleRate;
        buffers.push(message.timingSamples.buffer);
      }
      worker.postMessage(message,buffers);
    });
    if(request!==job)return;
    worker.terminate();worker=null;clearTimeout(workerTimer);workerTimer=null;workerReject=null;
    if(!result.analysis?.events?.length)throw new Error('안정적인 베이스 음을 찾지 못했어요. 베이스가 더 잘 들리는 구간이나 베이스 단독 음원을 선택해 주세요.');
    result.score.youtubeStart=source.youtubeStart||0;
    if(source.kind==='youtube-tab'){
      result.score.provenance.capture=source.endedEarly?'요청한 범위 중 시작 지연 또는 중간 종료로 받은 부분만 분석한 초안입니다.':'사용자가 공유한 이 탭의 재생 소리에서 선택한 범위를 분석한 초안입니다.';
      result.score.sourceCapture={kind:'youtube-tab',videoId:options.videoId,start:result.score.youtubeStart,duration:audio.duration};
    }
    if(source.kind==='youtube-service')result.score.provenance.capture='링크의 음원을 서버에서 준비하고, 이 기기의 저음 분석기로 만든 자동 초안입니다. 베이스 분리 AI의 결과는 아닙니다.';
    if(['youtube-tab','youtube-service'].includes(source.kind))result.score.provenance.source={kind:source.kind,videoId:options.videoId,start:result.score.youtubeStart,duration:audio.duration};
    if(source.separation){
      result.score.provenance.source={...(result.score.provenance.source||{}),kind:source.kind||source.separation,separation:source.separation,stemName:source.stemName};
      result.score.provenance.precision='사용자가 연결한 베이스 파일에서 음높이를, 같은 녹음의 원곡에서 박자 단서를 얻은 자동 채보입니다. 슬라이드와 빠른 반복음은 원곡으로 확인하세요.';
      if(source.separation==='browser-ai')result.score.provenance.precision='기기에서 HTDemucs로 베이스를 먼저 분리한 뒤 음을 옮겼어요. 분리 잔음과 빠른 꾸밈음은 원곡과 대조해 주세요.';
      result.analysis.diagnostics={...result.analysis.diagnostics,inputKind:source.separation,stemName:source.stemName};
      result.score.analysis={...result.score.analysis,diagnostics:result.analysis.diagnostics};
      if(source.kind==='youtube-service'&&source.separation==='browser-ai')result.score.provenance.capture='링크로 준비한 음원을 이 기기에서 AI로 베이스 분리 후 채보했어요.';
    }
    // Commit only after a usable result exists. Failed decoding or separation
    // must not rewrite the open library entry.
    $('cancelGenerationBtn').hidden=true;
    progress(.98,'악보를 구성하는 중');
    await saveBeforeSwitch();
    if(request!==job)return;
    window.BassPractice.setInputCaptureActive?.(false);
    await window.BassPractice.loadScore(result.score,{audioFile:file,source:'local'});
    if(request!==job)return;
    reviewStemFile=source.listenFile||null;
    reviewInput=reviewStemFile?{original:file,file:reviewStemFile,label:source.separation==='browser-ai'?'HTDemucs 분리 트랙':'연결한 베이스 트랙'}:
      soloInput()&&options.mode==='bass'?{original:file,file,label:'베이스 단독 입력'}:null;
    beforeManualEdit=null;resetEditHistory();analysis=result.analysis;activeOptions={...options,bpm:result.score.bpm,firstDownbeat:result.score.firstDownbeat,youtubeStart:result.score.youtubeStart};projectFile=file;selectedFile=file;activeProjectId=null;activeRelease=null;
    if($('savedTabName'))$('savedTabName').value=result.score.title;
    if(source.kind==='youtube-tab')$('generatorFileInfo').textContent='유튜브에서 받은 소리 · '+audio.duration.toFixed(1)+'초 · 이 기기에서 사용';
    if(source.kind==='youtube-service')$('generatorFileInfo').textContent='링크에서 준비한 음원 · '+audio.duration.toFixed(1)+'초 · 이 기기에서 분석';
    showOptions(activeOptions);showResult();
    status(source.kind==='youtube-tab'?(source.endedEarly?'요청한 범위 중 실제로 받은 부분만 세 난이도의 타브로 만들었어요. 전체 곡이 아닌 부분 악보입니다.':options.captureMode==='full'?'전체 곡의 소리 받기와 타브 분석을 마쳤어요. 원곡과 함께 음정과 박자를 확인해 주세요.':'선택한 구간의 세 난이도 타브 초안을 만들었어요. 원곡과 함께 확인해 주세요.'):'세 난이도의 자동 초안을 만들었어요. 음원과 함께 들으며 음정과 박자를 확인해 주세요.','success');
    if(source.kind==='youtube-service')status((options.captureMode==='full'?'전체 곡':'선택한 구간')+'을 링크로 준비해 세 난이도 타브 초안을 만들었어요. 음정과 박자는 원곡과 비교해 주세요.','success');
    await persist();openPractice();
  }
  function stemForListening(samples,rate){
    // A 22.05 kHz mono preview retains the bass harmonics and the original clock.
    const length=Math.ceil(samples.length/2),header=new ArrayBuffer(44),view=new DataView(header);
    const four=(offset,value)=>{for(let i=0;i<4;i++)view.setUint8(offset+i,value.charCodeAt(i));};
    four(0,'RIFF');view.setUint32(4,36+2*length,true);four(8,'WAVE');four(12,'fmt ');
    view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
    view.setUint32(24,rate/2,true);view.setUint32(28,rate,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
    four(36,'data');view.setUint32(40,2*length,true);
    const pcm=new Int16Array(length);
    for(let i=0;i<length;i++)pcm[i]=Math.round(Math.max(-1,Math.min(1,(samples[2*i]+(samples[2*i+1]??samples[2*i]))*.5))*32767);
    return new Blob([header,pcm],{type:'audio/wav'});
  }
  function soloInput(){return $('generatorMode').value==='bass'&&inheritedMode===null;}
  function wantsAI(){return !soloInput()&&$('generatorPrecision')?.value==='isolated';}
  async function analyzePrepared(audio,file,options,request,source={}){
    if(audio.left){
      const stem=await isolateInBrowser(audio,request);if(!stem||request!==job)return;
      const listenFile=stemForListening(stem.samples,stem.sampleRate);
      await analyzeAudio(stem,file,{...options,mode:'bass'},request,{...source,separation:'browser-ai',stemName:'HTDemucs',timingAudio:audio.timingAudio,listenFile});
    }else await analyzeAudio(audio,file,options,request,source);
  }
  async function generateFromLink(options){
    if(!linkAudioSource){status('링크 자동 분석 서버가 아직 연결되지 않았어요.','error');return;}
    const request=++job,controller=new AbortController(),manualTitle=Boolean($('generatorTitle').value.trim());
    linkAbortController=controller;busy(true);if($('scorePendingNotice'))$('scorePendingNotice').hidden=false;progress(null,'링크 자동 분석 서버를 확인하고 있어요.');window.BassPractice.pause();
    try{

      const result=await linkAudioSource.fetchAudio(options,{signal:controller.signal,onProgress:data=>{if(request===job){progress(data.progress,data.message);status(data.message);}}});
      if(request!==job)return;
      if(!manualTitle){options.title=result.title;automaticTitle=result.title;$('generatorTitle').value=result.title;}
      options={...options,captureMode:result.captureMode,rangeStart:result.rangeStart,rangeEnd:result.rangeEnd,acquisitionMethod:'server'};
      const file=new File([result.file],(options.title||'유튜브 연습곡').replace(/[<>:"/\\|?*]/g,'_').slice(0,70)+'.wav',{type:'audio/wav'});
      progress(null,'준비된 음원을 읽고 있어요.');const audio=await decodeFile(file,request,{stereo:wantsAI()});if(request!==job||!audio)return;
      if(Math.abs(audio.duration-result.duration)>.05)throw new Error('읽은 음원 길이가 서버의 구간 정보와 달라요.');
      await analyzePrepared(audio,file,options,request,{kind:'youtube-service',youtubeStart:result.youtubeStart});
    }catch(error){if(request===job)status(error.name==='AbortError'?'링크 자동 분석을 취소했어요.':error.message||'링크 자동 분석 서버에 연결하지 못했어요.','error');}
    finally{if(linkAbortController===controller)linkAbortController=null;finishGeneration(request);}
  }
  async function generate(){
    if(active)return;
    let options;
    try{options=readOptions({includeCaptureRange:true});}catch(e){status(e.message,'error');return;}
    if(!window.Worker||!window.BassAnalyzer){status('분석기를 불러오지 못했어요. 페이지를 새로고침하고 다시 시도해 주세요.','error');return;}
    if(inputSource==='youtube'){
      if(!options.videoId){status('타브를 만들 유튜브 동영상 링크를 넣어주세요. 음원 파일을 사용하려면 「음원 파일로 만들기」를 선택하세요.','error');return;}
      if(acquisitionMethod==='server'){await generateFromLink(options);return;}
      if(!youtubeSource){status('유튜브 소리 연결 기능을 불러오지 못했어요. 페이지를 새로고침하거나 음원 파일 방식을 사용해 주세요.','error');return;}
      const request=++job;busy(true);if($('scorePendingNotice'))$('scorePendingNotice').hidden=false;$('generationProgressWrap').hidden=true;window.BassPractice.setInputCaptureActive?.(true);
      try{

        pendingYoutubeOptions={...options,manualTitle:Boolean($('generatorTitle').value.trim())};
        await youtubeSource.open({...options,stereo:wantsAI()});
      }catch(e){if(request===job){pendingYoutubeOptions=null;youtubeSource.cancel();status(e.message,'error');finishGeneration(request);}}
      return;
    }
    if(!selectedFile){status('먼저 분석할 음원 파일을 선택해 주세요. 유튜브 링크를 사용하려면 「유튜브 링크로 만들기」를 선택하세요.','error');return;}
    const request=++job,file=selectedFile;busy(true);if($('scorePendingNotice'))$('scorePendingNotice').hidden=false;progress(0,'음원 읽는 중');status('음원을 이 브라우저에서 읽고 있어요.');window.BassPractice.pause();
    try{

      const useAI=!selectedStem&&wantsAI();
      const audio=await decodeFile(file,request,{stereo:useAI});if(request!==job||!audio)return;
      const currentScore=window.BassPractice.getScore();
      const retainedStart=file===projectFile&&options.videoId===currentScore.videoId?currentScore.youtubeStart||0:0;
      if(selectedStem){
        if(selectedStem===file)throw new Error('두 번째 칸에는 원곡과 구분되는 베이스 전용 파일을 넣어 주세요.');
        progress(.04,'채보에 사용할 베이스 파일을 읽고 있어요');
        const stem=await decodeFile(selectedStem,request);if(!stem||request!==job)return;
        if(Math.abs(stem.duration-audio.duration)>.35)throw new Error('두 파일의 길이가 '+Math.abs(stem.duration-audio.duration).toFixed(2)+'초 달라요. 같은 구간에서 앞뒤를 자르지 않고 내보낸 파일을 넣어 주세요.');
        await analyzeAudio(stem,file,{...options,mode:'bass'},request,{separation:'paired-stem',stemName:selectedStem.name,youtubeStart:retainedStart,timingAudio:audio,listenFile:selectedStem});
      }else await analyzePrepared(audio,file,options,request,{youtubeStart:retainedStart});
    }catch(e){
      if(request===job){
        status(e.message||'음원 분석을 완료하지 못했어요.','error');
        if(e.separationFailed)$('separationRecovery').hidden=false;
      }
    }
    finally{finishGeneration(request);}
  }
  function showResult(){
    const score=window.BassPractice.getScore();$('generationResult').hidden=false;$('noteEditor').hidden=false;
    const count=analysis?.events?.length;
    const separation=score.provenance?.source?.separation;
    const sourceLabel=separation==='browser-ai'?'HTDemucs 분리':separation==='paired-stem'?'연결한 분리 베이스':score.analysis?.mode==='mixed'?'빠른 혼합 DSP':score.analysis?.mode==='bass'?'베이스 단독 분석':'';
    $('generationSummary').textContent=`${score.title} · ${score.tuning.length}현 · ${score.measures.length}마디 · ${score.meter.join('/')} · ${score.bpm} BPM${count?` · 감지된 저음 ${count}개`:''}${sourceLabel?' · '+sourceLabel:''}`;
    const uncertain=reviewBars(score,'advanced').length;
    $('generationQuality').textContent=`${uncertain?`${uncertain}개 마디는 특히 확인이 필요해요. `:''}음높이는 자동 추정, 손가락·연주법 표시는 연습용 제안입니다. 원곡의 실제 연주법을 판별한 결과가 아니에요. 다른 악기의 저음과 박자도 확인해 주세요.${score.provenance?.rangeNotice?' '+score.provenance.rangeNotice:''}`;
    $('rebuildScoreBtn').disabled=!analysis||!!(selectedFile&&selectedFile!==projectFile);
    $('editorBar').innerHTML=score.measures.map(m=>`<option value="${m.index}">${m.index}마디</option>`).join('');
    $('editorLevel').value=window.BassPractice.getState().level;renderEditor();
  }
  function restDivision(note,score,level){
    if(note.type!=='rest')return 0;
    const triplet=note.tuplet===3||(level==='advanced'&&score.analysis?.rhythmGrid==='triplet');
    const divisions=triplet?3:4, ticks=note.duration*divisions;
    return ticks>=2-1e-7&&Math.abs(ticks-Math.round(ticks))<1e-7?divisions:0;
  }
  function insertAtRestEdge(note,original,divisions,atEnd){
    let ticks=Math.round(original.duration*divisions)-1;
    const pieces=[];
    for(const size of divisions===3?[12,9,6,3,2,1]:[16,12,8,6,4,3,2,1]){
      while(ticks>=size){pieces.push({type:'rest',duration:size/divisions,edited:true});ticks-=size;}
    }
    note.duration=1/divisions;
    if(atEnd)pieces.push(note);else pieces.unshift(note);
    let cursor=original.beat;
    for(const piece of pieces){
      piece.beat=cursor;cursor+=piece.duration;
      if(divisions===3&&piece.duration<1)piece.tuplet=3;
    }
    return pieces;
  }
  function renderEditor(){
    const score=window.BassPractice.getScore(),level=$('editorLevel').value,bar=Number($('editorBar').value)||1;
    const notes=score.measures[bar-1]?.notes[level];if(!notes)return;
    $('exportPreEdit').hidden=!beforeManualEdit;
    const beatUnit=4/score.meter[1],names=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
    const strings=score.tuning.map((midi,i)=>`${names[midi%12]} · ${score.tuning.length-i}번`);
    $('editorNotes').innerHTML=notes.map((n,i)=>`<tr data-edit-note="${i}"><td>${Number((1+n.beat/beatUnit).toFixed(2))}박</td><td><select data-edit-type aria-label="${i+1}번째 음 종류"><option value="note"${n.type==='note'?' selected':''}>연주음</option><option value="rest"${n.type==='rest'?' selected':''}>쉼표</option><option value="ghost"${n.type==='ghost'?' selected':''}>뮤트 ×</option>${restDivision(n,score,level)?['start','end'].map(edge=>`<option value="insert-${edge}">쉼표 ${edge==='start'?'앞':'끝'}에 ${restDivision(n,score,level)===3?'셋잇단음':'16분음'} 입력</option>`).join(''):''}</select></td><td><select data-edit-string aria-label="${i+1}번째 음 줄">${strings.map((s,j)=>`<option value="${j}"${(n.string??0)===j?' selected':''}>${s}</option>`).join('')}</select></td><td><input data-edit-fret type="number" min="0" max="24" step="1" value="${n.fret??0}" aria-label="${i+1}번째 음 프렛"></td><td><select data-edit-finger aria-label="${i+1}번째 음 왼손 손가락"><option value="">자동</option>${['0 · 개방현','1 · 검지','2 · 중지','3 · 약지','4 · 새끼'].map((label,j)=>`<option value="${j}"${n.leftFinger===j?' selected':''}>${label}</option>`).join('')}</select></td><td><select data-edit-technique aria-label="${i+1}번째 음 연주법">${[['finger','핑거'],['slap','슬랩 T'],['pop','팝 P'],['ghost','뮤트 ×'],['slide','슬라이드'],['hammer','해머온'],['pull','풀오프']].map(([value,label])=>`<option value="${value}"${(n.technique||(n.type==='ghost'?'ghost':'finger'))===value?' selected':''}>${label}</option>`).join('')}</select></td><td>${Number((n.duration/beatUnit).toFixed(2))}박</td></tr>`).join('');
    for(const row of $('editorNotes').querySelectorAll('tr')){const note=notes[Number(row.dataset.editNote)];if(note?.edited||note&&noteNeedsReview(note,score)){row.classList?.add('needs-review');const cell=row.querySelector('td');if(cell){const badge=document.createElement('span');badge.className='editor-review-badge';badge.textContent=note.edited?'수동 수정':'다시 듣기';cell.append(badge);}}}
    $('editorStatus').textContent=score.measures[bar-1].tip||'줄·프렛과 직접 사용할 손가락·연주법을 확인하세요.';notify('editor');
  }
  function refreshLevelStats(score){
    for(const key of Object.keys(levels)){
      const notes=score.measures.flatMap(m=>m.notes[key]).filter(n=>n.type!=='rest');
      score.levels[key].noteCount=notes.length;score.levels[key].fretRange=notes.length?[Math.min(...notes.map(n=>n.fret)),Math.max(...notes.map(n=>n.fret))]:[0,0];
      score.levels[key].facts=[`${score.levels[key].fretRange.join('–')}프렛`,key==='beginner'?'긴 음 위주':key==='intermediate'?'8분음표 격자':score.analysis?.rhythmGrid==='triplet'?'셋잇단 8분음표 격자':'16분음표 격자',`${notes.length}개 연주음`];
    }
  }
  async function saveMeasure(){
    if(active)return;
    const before=clone(window.BassPractice.getScore()),score=clone(before),level=$('editorLevel').value,bar=Number($('editorBar').value)||1,playback=window.BassPractice.getPlaybackSettings?.();
    projectBusy('수정 내용을 적용하는 중…');
    try{
      const notes=score.measures[bar-1].notes[level],insertions=new Map();let changed=false;
      for(const row of $('editorNotes').querySelectorAll('tr')){
        const n=notes[Number(row.dataset.editNote)],choice=row.querySelector('[data-edit-type]').value;
        const inserting=choice==='insert-start'||choice==='insert-end',type=inserting?'note':choice;
        const division=restDivision(n,score,level),original={beat:n.beat,duration:n.duration};
        if(type==='rest'){if(n.type==='rest')continue;Object.keys(n).forEach(k=>{if(!['beat','duration','tuplet'].includes(k))delete n[k];});n.type='rest';n.edited=true;changed=true;continue;}
        const string=Number(row.querySelector('[data-edit-string]').value),fret=Number(row.querySelector('[data-edit-fret]').value);
        if(!Number.isInteger(string)||string<0||string>=score.tuning.length)throw new Error('현재 악기의 줄을 선택해 주세요.');
        if(!Number.isInteger(fret)||fret<0||fret>24)throw new Error('프렛은 0–24 사이의 정수로 입력해 주세요.');
        if(!row.querySelector('[data-edit-fret]').value.trim())throw new Error('프렛을 입력해 주세요.');
        const previousFret=n.fret,finger=row.querySelector('[data-edit-finger]')?.value??'',technique=row.querySelector('[data-edit-technique]')?.value||'finger';
        const selectedTechnique=type==='ghost'?'ghost':technique,selectedType=selectedTechnique==='ghost'?'ghost':type;
        let leftFinger;
        if(fret===0)leftFinger=0;
        else if(finger===''||(finger==='0'&&previousFret===0))leftFinger=undefined;
        else{leftFinger=Number(finger);if(!Number.isInteger(leftFinger)||leftFinger<1||leftFinger>4)throw new Error('누르는 프렛은 손가락 1–4 또는 자동을 선택해 주세요.');}
        const oldTechnique=n.technique||(n.type==='ghost'?'ghost':'finger');
        if(selectedType===n.type&&string===n.string&&fret===n.fret&&leftFinger===(n.fret===0?0:n.leftFinger)&&selectedTechnique===oldTechnique)continue;
        changed=true;
        if(selectedType!==n.type||string!==n.string||fret!==n.fret){delete n.tieFromPrevious;delete n.tieToNext;}
        Object.assign(n,{type:selectedType,string,fret,midi:score.tuning[string]+fret,velocity:.72,edited:true});
        delete n.confidence;if(leftFinger===undefined)delete n.leftFinger;else n.leftFinger=leftFinger;
        n.technique=selectedTechnique;n.techniqueSource='manual';
        const names=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];n.name=names[n.midi%12]+(Math.floor(n.midi/12)-1);
        if(inserting&&division)insertions.set(n,insertAtRestEdge(n,original,division,choice==='insert-end'));
      }
      if(insertions.size)score.measures[bar-1].notes[level]=notes.flatMap(n=>insertions.get(n)||[n]);
      if(!changed){$('editorStatus').textContent='바뀐 내용이 없어요. 줄·프렛·연주법을 바꾼 뒤 적용해 주세요.';return;}
      const originalRows=new Map(before.measures[bar-1].notes[level].map(n=>[n.beat,n]));
      const editedRows=score.measures[bar-1].notes[level];
      const unchanged=editedRows.map(n=>JSON.stringify(originalRows.get(n.beat))===JSON.stringify(n)?originalRows.get(n.beat):null);
      window.BassInstruments?.annotateScore(score,{preserveFingering:true});
      unchanged.forEach((n,index)=>{if(n)editedRows[index]=n;});
      refreshLevelStats(score);
      for(const key of Object.keys(levels)){
        if(key!==level)score.levels[key]=before.levels[key];
        score.measures.forEach((m,index)=>{if(key!==level||index!==bar-1)m.notes[key]=before.measures[index].notes[key];});
      }
      await window.BassPractice.loadScore(score,{keepAudio:true,level,playback});
      rememberEdit(before,window.BassPractice.getScore(),level,bar);
      window.BassPractice.seekBar(bar);showResult();$('editorLevel').value=level;$('editorBar').value=bar;renderEditor();
      $('editorStatus').textContent=levels[level]+' '+bar+'마디에 수정 내용을 적용했어요. 되돌리기로 이전 상태와 비교할 수 있어요.';await persist();
    }catch(e){$('editorStatus').textContent=e.message;}
    finally{busy(false);}
  }
  // generic edit entry point for keyboard editing and chord tools: one undo step per call
  async function applyScoreEdit(mutate,{level,bar=1,beat=0,seek=true}={}){
    if(active)throw new Error('다른 작업이 끝난 뒤 다시 해 주세요.');
    const player=window.BassPractice,original=player.getScore(),state=player.getState(),score=clone(original);
    const lv=level||state.level;
    if(mutate(score)===false)return false;
    window.BassInstruments?.annotateScore(score,{preserveFingering:true});refreshLevelStats(score);
    const playback=player.getPlaybackSettings?.();
    await player.loadScore(score,{keepAudio:true,level:lv,playback});
    rememberEdit(original,player.getScore(),lv,bar);notify('editor');
    if(state.loop)player.setLoopRange({startBar:state.loopStart,endBar:state.loopEnd,enabled:true});
    if(seek)player.seekNote(bar,beat);
    persist();
    return true;
  }
  // open a generated score (chord solo) as a new library entry, keeping the original untouched
  async function openAsCopy(score,{keepAudio=false,level='advanced'}={}){
    if(active)throw new Error('다른 작업이 끝난 뒤 다시 해 주세요.');
    const player=window.BassPractice;
    window.BassInstruments?.annotateScore(score,{preserveFingering:false});refreshLevelStats(score);
    const playback=keepAudio?player.getPlaybackSettings?.():undefined;
    await player.loadScore(score,{keepAudio,level,playback});
    resetEditHistory();beforeManualEdit=null;
    return persist({force:true,asCopy:true});
  }
  async function applyPitchReview(selection,delta){
    const player=window.BassPractice, original=player.getScore(), state=player.getState();
    if(active||original!==selection.score||state.level!==selection.level)throw new Error('현재 악보에서 음을 다시 선택해 주세요.');
    const {bar,beat,level}=selection, score=clone(original);
    const notes=score.measures.flatMap(m=>m.notes[level]);
    const selected=score.measures[bar-1]?.notes[level].find(n=>Math.abs(n.beat-beat)<1e-7);
    if(selected?.type!=='note'||![-12,-1,0,1,12].includes(delta))throw new Error('연주음을 선택해 주세요.');
    const midi=selected.midi+delta;
    const choices=score.tuning.map((open,string)=>({string,fret:midi-open})).filter(p=>p.fret>=0&&p.fret<=24)
      .sort((a,b)=>Math.abs(a.string-selected.string)-Math.abs(b.string-selected.string)||Math.abs(a.fret-selected.fret)-Math.abs(b.fret-selected.fret));
    if(!choices.length)throw new Error('이 베이스의 연주 범위를 벗어나는 음이에요.');
    const start=notes.indexOf(selected);let first=start,last=start;
    while(first>0&&notes[first].tieFromPrevious&&notes[first-1].tieToNext)first--;
    while(last+1<notes.length&&notes[last].tieToNext&&notes[last+1].tieFromPrevious)last++;
    for(const n of notes.slice(first,last+1)){
      n.reviewed=true;
      if(delta){
        const names=['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
        Object.assign(n,choices[0],{midi,name:names[midi%12]+(Math.floor(midi/12)-1),edited:true});
        delete n.confidence;delete n.reviewReason;delete n.leftFinger;delete n.handPosition;
      }
    }
    const playback=player.getPlaybackSettings?.();
    projectBusy('확인한 음을 악보에 반영하는 중…');
    try{
      if(delta){window.BassInstruments.annotateScore(score,{preserveFingering:true});refreshLevelStats(score);}
      await player.loadScore(score,{keepAudio:true,level,playback});
      rememberEdit(original,player.getScore(),level,bar);
      showResult();$('editorLevel').value=level;$('editorBar').value=bar;renderEditor();
      if(state.loop)player.setLoopRange({startBar:state.loopStart,endBar:state.loopEnd,enabled:true});
      player.seekNote(bar,beat);
      const auto=$('rememberProject').checked;
      const saved=await persist();
      return {saved:Boolean(saved),auto};
    }finally{busy(false);}
  }
  async function rebuild(){
    if(!analysis||active)return;
    projectBusy('악보를 다시 구성하는 중…');
    try{
      if(selectedFile&&selectedFile!==projectFile)throw new Error('새로 선택한 음원은 위의 타브 만들기로 먼저 분석해 주세요. 현재 악보의 분석 결과와 다른 파일이에요.');
      const options={...activeOptions,...readOptions()};
      if(options.firstDownbeat!==null&&options.firstDownbeat>=analysis.duration)throw new Error('첫 마디 시작 시간을 음원 길이 안으로 입력해 주세요.');
      if(options.mode!==(activeOptions?.mode||'mixed'))throw new Error('음원 종류를 바꿀 때는 위의 타브 만들기로 다시 분석해 주세요.');
      const instrument=window.BassInstruments?.instrument(options.stringCount),range=analysis.diagnostics?.pitchRange||[28,55];
      if(instrument&&options.stringCount!==(activeOptions?.stringCount||4)&&(instrument.minMidi<range[0]||instrument.maxMidi>range[1]))throw new Error('선택한 현 수의 넓은 음역을 확인하려면 위의 타브 만들기로 음원을 다시 분석해 주세요.');
      const previousScore=window.BassPractice.getScore();
      const score=window.BassAnalyzer.compose(analysis,options);
      score.youtubeStart=options.videoId===previousScore.videoId?previousScore.youtubeStart||0:0;
      if(options.videoId===previousScore.videoId&&previousScore.provenance?.capture)score.provenance={...score.provenance,capture:previousScore.provenance.capture};
      if(options.videoId===previousScore.videoId&&previousScore.provenance?.source)score.provenance={...score.provenance,source:clone(previousScore.provenance.source)};
      if(previousScore.provenance?.source?.separation)score.provenance.precision=previousScore.provenance.precision;
      await window.BassPractice.loadScore(score,{keepAudio:true});
      resetEditHistory();activeOptions={...options,bpm:score.bpm,firstDownbeat:score.firstDownbeat,youtubeStart:score.youtubeStart};showOptions(activeOptions);showResult();
      status('박자 설정으로 세 난이도를 다시 구성했어요. 직접 수정한 음은 분석 결과로 다시 만들어집니다.','success');await persist();
    }catch(e){status(e.message||'설정을 적용하지 못했어요.','error');}
    finally{busy(false);}
  }
  function currentAudioFile(){return window.BassPractice.getAudioFile?.()||projectFile;}
  function payload(){return {name:$('savedTabName')?.value.trim().slice(0,80)||window.BassPractice.getScore().title,format:'bass-practice-project',version:1,...(beforeManualEdit?{beforeManualEdit:clone(beforeManualEdit)}:{}),score:clone(window.BassPractice.getScore()),analysis:analysis?clone(analysis):null,settings:activeOptions,playback:window.BassPractice.getPlaybackSettings?.()||null,sourceName:currentAudioFile()?.name||null,savedAt:new Date().toISOString()};}
  function downloadProject(){
    const data=payload(),blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url;a.download=`${data.score.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').slice(0,60)}-bass-project.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
    status('악보 프로젝트를 저장했어요. 원곡 파일은 포함되지 않으므로 다시 열 때 함께 선택해 주세요.','success');
  }
  function validateProject(data){
    if(data?.format!=='bass-practice-project'||data.version!==1||!data.score)throw new Error('이 연습실에서 저장한 악보 프로젝트 파일을 선택해 주세요.');
    if(data.analysis){
      const a=data.analysis;
      if(!Number.isFinite(a.duration)||a.duration<=0||a.duration>MAX_SECONDS||!Array.isArray(a.events)||a.events.length>20000)throw new Error('분석 정보의 길이나 음 개수가 올바르지 않아요.');
      for(const n of a.events)if(!Number.isFinite(n.start)||!Number.isFinite(n.end)||n.start<0||n.end<=n.start||n.end>a.duration+.1||!Number.isInteger(n.midi)||n.midi<23||n.midi>72)throw new Error('프로젝트에 올바르지 않은 음 정보가 있어요.');
    }
    const result={...data};
    if(window.BassPractice.validateScore)result.score=window.BassPractice.validateScore(data.score);
    if(data.beforeManualEdit!=null)result.beforeManualEdit=window.BassPractice.validateScore(data.beforeManualEdit);
    if(data.playback!=null)result.playback=window.BassPractice.validatePlaybackSettings(data.playback);
    return result;
  }
  function settingsFor(data){
    const score=data.score;
    return {title:score.title,videoId:score.videoId||'',youtubeStart:score.youtubeStart||0,bpm:score.bpm,firstDownbeat:score.firstDownbeat,meter:score.meter,
      mode:data.settings?.mode==='bass'?'bass':'mixed',stringCount:score.tuning?.length||data.settings?.stringCount||4,
      rhythmGrid:data.settings?.rhythmGrid||score.analysis?.rhythmGrid||'auto',
      captureMode:data.settings?.captureMode==='range'?'range':'full',rangeStart:data.settings?.rangeStart,rangeEnd:data.settings?.rangeEnd,
      acquisitionMethod:data.settings?.acquisitionMethod==='server'?'server':'tab',
      playStyle:score.playStyle||data.settings?.playStyle||'fingerstyle',handSpan:score.handSpan||data.settings?.handSpan||'compact'};
  }
  function libraryStatus(message,kind='idle'){if($('libraryStatus')){$('libraryStatus').textContent=message;$('libraryStatus').dataset.state=kind;}}
  async function refreshLibrary(selected=activeProjectId){
    if(!window.BassTabLibrary)throw new Error('악보 보관함을 불러오지 못했어요. 페이지를 새로고침해 주세요.');
    const allRows=await window.BassTabLibrary.list({includeTrash:true});
    libraryRows=allRows.filter(row=>!row.trashedAt);
    lastTrashedId=allRows.filter(row=>row.trashedAt).sort((a,b)=>String(b.trashedAt).localeCompare(String(a.trashedAt)))[0]?.id||null;
    if($('undoDeleteTabBtn'))$('undoDeleteTabBtn').hidden=!lastTrashedId;
    if($('savedTabSelect')){
      $('savedTabSelect').innerHTML='<option value="">저장한 악보를 선택하세요</option>'+libraryRows.map(row=>`<option value="${esc(row.id)}">${esc(row.name)} · ${row.stringCount}현 · ${row.bars}마디${row.hasAudio?' · 음원 포함':''}</option>`).join('');
      const options=Object.entries(repertoire).map(([key,track])=>`<option value="release:${key}">${esc(track.title)} · ${esc(track.label)}</option>`).join('');
      if(options)$('savedTabSelect').innerHTML+='<optgroup label="연습 곡집">'+options+'</optgroup>';
      $('savedTabSelect').value=libraryRows.some(row=>row.id===selected)?selected:activeRelease?'release:'+activeRelease:'';
    }
    if($('libraryCount'))$('libraryCount').textContent=`${libraryRows.length}곡 / 100곡`;
    savedProject=libraryRows[0]||null;$('resumeProjectBtn').hidden=!savedProject;
    if(savedProject)$('resumeProjectBtn').textContent='마지막 저장 악보 이어하기';
    if($('loadSavedTabBtn'))$('loadSavedTabBtn').disabled=active||!$('savedTabSelect')?.value;
    if($('deleteSavedTabBtn'))$('deleteSavedTabBtn').disabled=active||!$('savedTabSelect')?.value;
    notify('library');return libraryRows;
  }
  async function persist({force=false,asCopy=false}={}){
    if(!$('rememberProject').checked&&!force)return null;
    const data={...payload(),audioFile:currentAudioFile()},saveAudio=$('rememberAudio')?.checked===true;
    try{
      if(!window.BassTabLibrary)throw new Error('악보 보관함을 불러오지 못했어요.');
      data.savedLoops=window.BassTabLibrary.readLoops(data.score,window.BassPractice.getLoopProject());
      const row=await window.BassTabLibrary.save(data,{id:asCopy?null:activeProjectId,saveAudio});
      window.BassPractice.setLoopProject({id:row.id,grid:window.BassTabLibrary.loopKey(data.score),savedLoops:data.savedLoops});
      activeRelease=null;activeProjectId=row.id;await refreshLibrary(row.id);
      libraryStatus(`「${row.name}」을 이 브라우저에 저장했어요.${row.hasAudio?' 원곡 파일도 함께 보관합니다.':' 음원은 포함되지 않아요. 다른 기기에서는 백업 파일로 가져오세요.'}`,'success');
      return row;
    }catch(e){libraryStatus(`현재 악보는 그대로 열려 있어요. 보관함 저장에 실패했어요: ${e.message||'저장 공간을 확인해 주세요.'} 「악보 프로젝트 저장」으로 백업할 수 있어요.`,'error');return null;}
  }
  async function saveBeforeSwitch(){
    if(activeProjectId&&$('rememberProject').checked){const saved=await persist();if(!saved)throw new Error('현재 악보를 저장하지 못해 전환을 멈췄어요. 프로젝트를 백업하거나 자동 저장을 해제한 뒤 다시 시도해 주세요.');}
  }
  async function findSaved(){
    try{await refreshLibrary();libraryStatus(libraryRows.length?'저장된 악보를 선택하면 바로 열 수 있어요.':'아직 저장한 악보가 없어요. 새 곡을 만들거나 현재 악보를 저장해 보세요.');}
    catch(e){libraryStatus(e.message||'브라우저 저장 공간을 사용할 수 없어요. JSON 백업을 이용해 주세요.','error');}
  }
  async function loadRecord(data,id=null){
    data=validateProject(data);setStem(null);reviewInput=null;reviewStemFile=null;const file=data.audioFile||null;
    await window.BassPractice.loadScore(data.score,{audioFile:file,source:file?'local':'synth',playback:data.playback,loopProject:id&&data.savedLoops!==undefined?{id,grid:window.BassTabLibrary.loopKey(data.score),savedLoops:data.savedLoops}:null});
    activeRelease=null;resetEditHistory();beforeManualEdit=data.beforeManualEdit||null;analysis=data.analysis||null;selectedFile=projectFile=file;activeProjectId=id;activeOptions=settingsFor(data);
    showOptions(activeOptions);showResult();
    if($('savedTabName'))$('savedTabName').value=data.name||data.score.title;
    if($('rememberAudio'))$('rememberAudio').checked=Boolean(file);
    $('generatorFileInfo').textContent=file?`${file.name||data.sourceName||'저장한 음원'} · 이 브라우저에 저장한 음원`:data.sourceName?`이전 음원: ${data.sourceName} · 원곡은 아래에서 다시 연결해 주세요.`:'저장한 악보를 열었어요. 원곡은 아래에서 다시 연결할 수 있어요.';
    if($('savedTabSelect'))$('savedTabSelect').value=id||'';
  }
  async function importProject(file){
    if(!file||active)return;
    projectBusy('저장한 악보를 여는 중…');
    try{
      if(file.size>16*1024*1024)throw new Error('프로젝트 파일은 16 MB 이내로 선택해 주세요.');
      const data=validateProject(JSON.parse(await file.text()));
      // JSON imports never attach media or overwrite another project by title or ID.
      delete data.audioFile;delete data.id;
      await saveBeforeSwitch();
      await loadRecord(data,null);
      status('악보 프로젝트를 열었어요. 가이드음은 바로 재생할 수 있고, 원곡은 아래에서 다시 연결할 수 있어요.','success');
      await persist();openPractice();
    }catch(e){status(e instanceof SyntaxError?'프로젝트 파일을 읽지 못했어요. 올바른 JSON 파일을 선택해 주세요.':e.message,'error');}
    finally{$('projectImportInput').value='';busy(false);}
  }
  async function loadSaved(id){
    if(active||!id)return;
    if(id.startsWith('release:'))return openRelease(id.slice(8));
    projectBusy('저장한 악보를 여는 중…');
    try{
      await saveBeforeSwitch();
      const data=await window.BassTabLibrary.get(id);if(!data)throw new Error('저장한 악보를 찾지 못했어요. 보관함을 다시 확인해 주세요.');
      await loadRecord(data,id);await refreshLibrary(id);
      status('저장한 악보로 바꿨어요. 난이도를 선택하고 연습을 이어가세요.','success');
      libraryStatus(`「${data.name||data.score.title}」을 열었어요.`,'success');openPractice();
    }catch(e){libraryStatus(e.message||'저장한 악보를 열지 못했어요.','error');}
    finally{busy(false);}
  }
  async function openRelease(key,{initial=false}={}){
    const track=repertoire[key];
    if(!track||active)return;
    projectBusy('곡집 악보를 여는 중…');
    try{
      if(!initial)await saveBeforeSwitch();
      const response=await fetch(track.file);
      if(!response.ok)throw new Error('곡집 악보를 열지 못했어요. 연결을 확인하고 다시 시도하세요.');
      const data=await response.json();
      window.BassInstruments.annotateScore(data.score,{preserveFingering:true});
      await loadRecord(data);activeRelease=key;
      if($('savedTabSelect'))$('savedTabSelect').value='release:'+key;
      if(!initial)openPractice();
      status('곡집 악보를 열었어요. 수정본은 내 보관함에 저장할 수 있어요.','success');
    }catch(error){
      const message='악보 열기 실패 · '+error.message;
      status(message,'error');libraryStatus(message,'error');
      if($('catalogStatus'))$('catalogStatus').textContent=message;
      if($('mapFeedback'))$('mapFeedback').textContent=message;
    }finally{busy(false);}
  }
  async function refinger(count){
    const player=window.BassPractice,previous=player.getScore(),inst=window.BassInstruments.instrument(count);
    if(active||count===previous.tuning.length)return;
    const notes=previous.measures.flatMap(m=>Object.values(m.notes).flat()).filter(n=>n.type!=='rest');
    if(notes.some(n=>n.midi<inst.minMidi||n.midi>inst.maxMidi))throw new Error('선택한 베이스에서 원래 음높이를 모두 연주할 수 없어요.');
    const state=player.getState(), playback=player.getPlaybackSettings();
    projectBusy('운지를 다시 배치하는 중…');
    try{
      const score=clone(previous);
      window.BassInstruments.annotateScore(score,{stringCount:count,preserveFingering:false});
      refreshLevelStats(score);
      // The note table can retain verified pitches even when the selected instrument changes.
      for(const level of Object.keys(score.levels)){
        score.levels[level].facts=score.levels[level].facts.filter(f=>!/^\d현 표준 튜닝/.test(f));
        score.levels[level].facts.unshift(count+'현 표준 튜닝');
      }
      await player.loadScore(score,{keepAudio:true,level:state.level,playback});
      player.seekBar(state.currentBar);if(state.loop)player.setLoopRange({startBar:state.loopStart,endBar:state.loopEnd,enabled:true});
      activeOptions={...(activeOptions||settingsFor({score})),stringCount:count};
      $('generatorStrings').value=count;resetEditHistory();showResult();
    }finally{busy(false);}
  }
  async function resume(){if(savedProject&&!active)await loadSaved(savedProject.id);}
  async function saveCurrent(asCopy=false){
    if(active)return;projectBusy('악보를 보관함에 저장하는 중…');
    try{await persist({force:true,asCopy});}finally{busy(false);}
  }
  function downloadJSON(data,filename){
    const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }
  async function exportLibrary(){
    if(active)return;projectBusy('악보 보관함을 백업하는 중…');
    try{
      const data=await window.BassTabLibrary.exportAll();if(!data.projects.length)throw new Error('백업할 저장 악보가 없어요. 현재 악보부터 저장해 주세요.');
      downloadJSON(data,`bass-tab-library-${new Date().toISOString().slice(0,10)}.json`);
      libraryStatus(`${data.projects.length}곡의 악보를 백업했어요. 원곡 파일은 포함되지 않습니다.`,'success');
    }catch(e){libraryStatus(e.message||'보관함을 백업하지 못했어요.','error');}finally{busy(false);}
  }
  async function importLibrary(file){
    if(!file||active)return;projectBusy('악보 보관함을 가져오는 중…');
    try{
      if(file.size>32*1024*1024)throw new Error('보관함 백업 파일은 32 MB 이내로 선택해 주세요.');
      const backup=JSON.parse(await file.text());
      if(backup?.format!=='bass-tab-library'||backup.version!==1||!Array.isArray(backup.projects)||!backup.projects.length||backup.projects.length>100)throw new Error('이 연습실에서 내보낸 악보 보관함 백업을 선택해 주세요.');
      const projects=backup.projects.map(project=>{const clean=validateProject(project);delete clean.id;delete clean.audioFile;return clean;});
      const rows=await window.BassTabLibrary.saveMany(projects);await refreshLibrary(activeProjectId);
      libraryStatus(`${rows.length}곡을 새 항목으로 가져왔어요. 위 목록에서 원하는 악보를 선택해 주세요.`,'success');
    }catch(e){libraryStatus(e instanceof SyntaxError?'백업 파일의 JSON 형식이 올바르지 않아요.':e.message,'error');}
    finally{if($('importLibraryInput'))$('importLibraryInput').value='';busy(false);}
  }
  async function hideSaved(){
    if($('savedTabSelect')?.value.startsWith('release:')){libraryStatus('연습 곡집의 원본은 항상 열 수 있어요. 내 보관함의 복사본을 선택해 주세요.');return;}
    const id=$('savedTabSelect')?.value;if(active||!id)return;projectBusy('보관함을 정리하는 중…');
    try{await window.BassTabLibrary.trash(id);lastTrashedId=id;if(activeProjectId===id)activeProjectId=null;await refreshLibrary(activeProjectId);if($('undoDeleteTabBtn'))$('undoDeleteTabBtn').hidden=false;libraryStatus('악보를 목록에서 숨겼어요. 되돌리기로 복원할 수 있어요. 현재 열린 악보는 유지돼요.');}
    catch(e){libraryStatus(e.message,'error');}finally{busy(false);}
  }
  async function undoHide(){
    if(active||!lastTrashedId)return;projectBusy('악보를 복원하는 중…');
    try{await window.BassTabLibrary.restore(lastTrashedId);await refreshLibrary(lastTrashedId);libraryStatus('숨긴 악보를 다시 목록에 넣었어요.','success');}
    catch(e){libraryStatus(e.message,'error');}finally{busy(false);}
  }
  async function openSample(){
    if(active)return;
    projectBusy('예시곡을 여는 중…');
    try{
      await saveBeforeSwitch();
      await window.BassPractice.loadScore(clone(sampleScore),{source:'synth'});
      beforeManualEdit=null;resetEditHistory();analysis=null;reviewInput=null;reviewStemFile=null;setStem(null);projectFile=null;selectedFile=null;activeOptions=null;activeProjectId=null;activeRelease=null;if($('savedTabName'))$('savedTabName').value=sampleScore.title;if($('savedTabSelect'))$('savedTabSelect').value='';$('generationResult').hidden=true;$('noteEditor').hidden=true;
      status('기존 예시곡 「산책의 방해」를 열었어요. 새 파일을 넣어 다른 곡도 분석할 수 있어요.');
      openPractice();$('songTitle').scrollIntoView({behavior:'smooth',block:'center'});
    }catch(e){status(e.message||'예시곡을 열지 못했어요.','error');}
    finally{busy(false);}
  }
  function demoFile(){
    const rate=22050,duration=16,buffer=new ArrayBuffer(44+rate*duration*2),view=new DataView(buffer);
    const word=(p,s)=>{for(let i=0;i<s.length;i++)view.setUint8(p+i,s.charCodeAt(i));};
    word(0,'RIFF');view.setUint32(4,buffer.byteLength-8,true);word(8,'WAVE');word(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,rate,true);view.setUint32(28,rate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);word(36,'data');view.setUint32(40,rate*duration*2,true);
    const notes=[28,31,33,35,38,36,33,28];
    for(let i=0;i<rate*duration;i++){
      const time=i/rate,index=Math.floor(time/.5),local=time% .5,midi=notes[index%notes.length];
      const f=440*2**((midi-69)/12),envelope=Math.min(1,local/.008)*Math.max(0,Math.min(1,(.44-local)/.08));
      const rest=index%16===7||index%16===15;
      const value=rest?0:envelope*.5*(Math.sin(2*Math.PI*f*time)+.3*Math.sin(4*Math.PI*f*time)+.15*Math.sin(6*Math.PI*f*time));
      view.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,value))*32767),true);
    }
    return new File([buffer],'16초-연습-베이스.wav',{type:'audio/wav'});
  }
  $('generatorAudioInput').addEventListener('change',e=>chooseFile(e.target.files[0]));
  if(window.BassYouTubeSource){
    youtubeSource=window.BassYouTubeSource.create({
      onStatus:status,
      onTitle:title=>{if(pendingYoutubeOptions&&!pendingYoutubeOptions.manualTitle){pendingYoutubeOptions.title=title;automaticTitle=title;$('generatorTitle').value=title;}},
      onCancel:cancel,
      onError:error=>{pendingYoutubeOptions=null;window.BassPractice.setInputCaptureActive?.(false);if($('scorePendingNotice'))$('scorePendingNotice').hidden=true;busy(false);status(error.message,'error');},
      onProgress:data=>{if(active&&pendingYoutubeOptions&&data.recording)$('generationProgressText').textContent='유튜브 소리를 '+Math.floor(data.duration)+'초 받았어요.';},
      onResult:async result=>{
        if(!active||!pendingYoutubeOptions)return;
        const request=job,options={...pendingYoutubeOptions};delete options.manualTitle;
        pendingYoutubeOptions=null;youtubeSource.cancel();
        try{const file=new File([result.file],(options.title||result.title||'유튜브 연습곡').replace(/[<>:"/\\|?*]/g,'_').slice(0,70)+'.wav',{type:'audio/wav'});
        const endedEarly=result.endedEarly===true||result.completeRange===false;
        if(endedEarly){options.captureMode='range';options.rangeStart=result.youtubeStart;options.rangeEnd=result.youtubeStart+result.duration;}
        const input=wantsAI()?await decodeFile(file,request,{stereo:true}):result;
        if(!input||request!==job)return;
        await analyzePrepared(input,file,options,request,{kind:'youtube-tab',youtubeStart:result.youtubeStart,endedEarly});}
        catch(e){if(request===job)status(e.message||'받은 소리를 분석하지 못했어요.','error');}
        finally{finishGeneration(request);}
      }
    });
  }
  $('generatorTitle').addEventListener('input',()=>{automaticTitle='';});
  $('generatorMode').addEventListener('change',()=>{inheritedMode=null;renderPrecision();});
  $('generatorYoutube').addEventListener('input',()=>{if(active)return;inheritedVideo=null;if(inheritedMode!==null){$('generatorMode').value='mixed';inheritedMode=null;}clearDerivedTiming();if(inputSource==='youtube'&&automaticTitle&&$('generatorTitle').value===automaticTitle){$('generatorTitle').value='';automaticTitle='';}});
  for(const id of Object.keys(derivedTiming))$(id).addEventListener('input',()=>{derivedTiming[id]=null;});
  window.addEventListener('pagehide',()=>{if(pendingYoutubeOptions||linkAbortController)cancel();});
  $('youtubeAutomaticBtn')?.addEventListener('click',()=>{if(active)return;if(!linkAudioSource){status(serviceConfiguration.error||'링크 자동 분석 서버가 아직 연결되지 않았어요.','error');return;}acquisitionMethod='server';renderAcquisition();renderCaptureRange();status('유튜브 링크를 넣으면 소리 공유 없이 자동 처리를 요청해요.');});
  $('youtubeTabBtn')?.addEventListener('click',()=>{if(active)return;acquisitionMethod='tab';renderAcquisition();renderCaptureRange();status('탭 소리 방식은 공유 승인과 실제 재생이 필요해요.');});
  $('youtubeSourceBtn')?.addEventListener('click',()=>{if(!active){setInputSource('youtube');status('유튜브 링크를 넣어주세요. 기본은 전체 곡이며, 원하는 부분만 시간으로 정할 수도 있어요.');}});
  $('fileSourceBtn')?.addEventListener('click',()=>{if(!active){setInputSource('file');status('분석할 음원 파일을 선택해 주세요. 파일은 이 기기에서 분석해요.');}});
  $('youtubeFullBtn')?.addEventListener('click',()=>{if(active)return;if(captureMode!=='full')clearDerivedTiming();captureMode='full';renderCaptureRange();});
  $('youtubePartialBtn')?.addEventListener('click',()=>{if(active)return;if(captureMode!=='range')clearDerivedTiming();captureMode='range';if(!$('youtubeRangeStart').value.trim())$('youtubeRangeStart').value='0:00';renderCaptureRange();$('youtubeRangeStart').focus();});
  for(const id of ['youtubeRangeStart','youtubeRangeEnd'])$(id)?.addEventListener('input',()=>{if(!active){clearDerivedTiming();renderCaptureRange();}});
  function renderPrecision(){
    const field=$('generatorPrecision'),hint=$('precisionHint');if(!field||!hint)return;
    const paired=inputSource==='file'&&!!selectedStem,solo=soloInput();field.disabled=active||paired||solo;
    hint.textContent=paired?'연결한 베이스 파일을 채보에 사용해요.':solo?'베이스 단독 음원을 선택했어요. 추가 분리 없이 바로 채보해요.':field.value==='isolated'?'원곡은 이 기기에 머물러요. 처음에는 모델 약 181 MB와 실행 파일을 받고, 이후에는 기기 성능과 곡 길이에 따라 몇 분 이상 걸릴 수 있어요.':'다른 악기와 베이스가 많이 겹치면 AI 정밀 채보를 선택하세요.';
  }
  const precisionPreference='bassroom-transcription-precision-v1';
  try{
    const preference=window.localStorage.getItem(precisionPreference);
    if($('generatorPrecision')&&['fast','isolated'].includes(preference))$('generatorPrecision').value=preference;
  }catch(_){}
  $('generatorPrecision')?.addEventListener('change',()=>{
    try{window.localStorage.setItem(precisionPreference,$('generatorPrecision').value);}catch(_){}
    renderPrecision();
  });
  $('recoverWithStem').addEventListener('click',()=>{
    if(active)return;
    $('stemSetup').open=true;
    status('원곡과 시작 위치·길이가 같은 분리 베이스 파일을 연결한 뒤 타브 만들기를 누르세요.');
    $('bassStemInput').focus();
  });
  $('recoverWithFast').addEventListener('click',()=>{
    if(active)return;
    $('generatorMode').value='mixed';inheritedMode=null;
    const field=$('generatorPrecision');field.value='fast';field.dispatchEvent(new Event('change'));
    status('빠른 혼합 채보를 선택했어요. 다른 악기의 저음도 잡힐 수 있어요. 시작하려면 타브 만들기를 누르세요.');
    $('generateTabBtn').focus();
  });
  $('bassStemInput')?.addEventListener('change',e=>{if(!active)setStem(e.target.files?.[0]);});
  $('clearStem')?.addEventListener('click',()=>{if(!active)setStem(null);});
  let tempoTaps=[];
  function setGridTempo(bpm){
    if(!Number.isFinite(bpm)||bpm<40||bpm>240){
      $('gridTempoStatus').textContent='40–240 BPM 범위에서 맞출 수 있어요.';return;
    }
    $('generatorBpm').value=String(Math.round(bpm*10)/10);derivedTiming.generatorBpm=null;
    $('gridTempoStatus').textContent=$('generatorBpm').value+' BPM · 채보 설정에 입력했어요.';
    const details=$('generatorBpm').closest?.('details');if(details)details.open=true;
  }
  $('tapGridTempo')?.addEventListener('click',()=>{
    const now=performance.now();
    if(!tempoTaps.length||now-tempoTaps.at(-1)>1900)tempoTaps=[];
    if(tempoTaps.length&&now-tempoTaps.at(-1)<160)return;
    tempoTaps=[...tempoTaps.slice(-7),now];
    if(tempoTaps.length<4){$('gridTempoStatus').textContent=tempoTaps.length+'/4 · 4분음표 박에 맞춰 계속 누르세요.';return;}
    const gaps=tempoTaps.slice(1).map((t,i)=>t-tempoTaps[i]).sort((a,b)=>a-b);
    const center=Math.floor(gaps.length/2),median=gaps.length%2?gaps[center]:(gaps[center-1]+gaps[center])/2;
    setGridTempo(60000/median);
  });
  for(const [id,factor] of [['halveGridTempo',.5],['doubleGridTempo',2]]){
    $(id)?.addEventListener('click',()=>{
      const value=Number($('generatorBpm').value);
      if(!value){$('gridTempoStatus').textContent='먼저 BPM을 입력하거나 네 번 탭해 주세요.';return;}
      setGridTempo(value*factor);
    });
  }
  $('generateTabBtn').addEventListener('click',generate);$('cancelGenerationBtn').addEventListener('click',cancel);
  $('demoAudioBtn').addEventListener('click',()=>{chooseFile(demoFile());$('generatorYoutube').value='';$('generatorBpm').value=120;$('generatorStart').value=0;$('generatorMeter').value='4/4';$('generatorMode').value='bass';generate();});
  $('exportPreEdit').addEventListener('click',()=>{
    if(!beforeManualEdit)return;
    const project=payload();project.score=clone(beforeManualEdit);delete project.beforeManualEdit;
    downloadJSON(project,'bass-tab-before-edit.json');
  });
  $('rebuildScoreBtn').addEventListener('click',rebuild);$('exportProjectBtn').addEventListener('click',downloadProject);
  $('resumeProjectBtn').addEventListener('click',resume);$('sampleSongBtn').addEventListener('click',openSample);
  $('projectImportInput').addEventListener('change',e=>importProject(e.target.files[0]));
  $('localAudioInput').addEventListener('change',async()=>{if(active||!(analysis||activeProjectId)||!window.BassPractice.getAudioFile?.())return;projectBusy('연결한 음원 정보를 저장하는 중…');try{await persist();}finally{busy(false);}});
  $('editorLevel').addEventListener('change',renderEditor);$('editorBar').addEventListener('change',renderEditor);$('saveMeasureBtn').addEventListener('click',saveMeasure);
  $('listenEditorBarBtn').addEventListener('click',()=>{openPractice();window.BassPractice.pause();window.BassPractice.seekBar(Number($('editorBar').value)||1);$('songTitle').scrollIntoView({behavior:'smooth',block:'center'});});
  $('openGeneratedScoreBtn').addEventListener('click',()=>{openPractice();$('songTitle').scrollIntoView({behavior:'smooth',block:'center'});});
  const drop=$('audioDropZone');
  for(const name of ['dragenter','dragover'])drop.addEventListener(name,e=>{e.preventDefault();if(!active)drop.classList.add('is-dragover');});
  for(const name of ['dragleave','drop'])drop.addEventListener(name,e=>{e.preventDefault();drop.classList.remove('is-dragover');if(name==='drop'&&!active)chooseFile(e.dataTransfer.files[0]);});
  $('savedTabSelect')?.addEventListener('change',()=>loadSaved($('savedTabSelect').value));
  $('loadSavedTabBtn')?.addEventListener('click',()=>loadSaved($('savedTabSelect').value));
  $('saveTabBtn')?.addEventListener('click',()=>saveCurrent(false));$('saveTabCopyBtn')?.addEventListener('click',()=>saveCurrent(true));
  $('exportLibraryBtn')?.addEventListener('click',exportLibrary);$('importLibraryInput')?.addEventListener('change',e=>importLibrary(e.target.files[0]));
  $('deleteSavedTabBtn')?.addEventListener('click',hideSaved);$('undoDeleteTabBtn')?.addEventListener('click',undoHide);
  if($('savedTabName'))$('savedTabName').value=sampleScore.title;
  setInputSource(inputSource);
  window.BassGenerator={applyScoreEdit,openAsCopy,getReviewInput:file=>reviewInput?.original===file?reviewInput:null,getReviewStem:()=>reviewInput?.original===window.BassPractice.getAudioFile()?reviewStemFile:null,applyPitchReview,parseVideoId:videoId,getActivityState,getLibraryState,getEditorState,openSaved:loadSaved,openRelease,refinger,refreshLibrary,undoEdit:()=>applyEditHistory('undo'),redoEdit:()=>applyEditHistory('redo'),nextReviewBar,subscribe(listener){if(typeof listener!=='function')throw new Error('구독 함수를 전달해 주세요.');subscribers.add(listener);return ()=>subscribers.delete(listener);}};
  findSaved();
})();
