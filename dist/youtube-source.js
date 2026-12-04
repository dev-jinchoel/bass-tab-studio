/* User-selected tab audio input. The original YouTube player stays visible. */
(function(root){
  'use strict';
  const MAX_SECONDS=480;
  let apiPromise=null;
  function loadPlayerApi(){
    if(root.YT&&root.YT.Player)return Promise.resolve(root.YT);
    if(apiPromise)return apiPromise;
    apiPromise=new Promise(function(resolve,reject){
      let timer,poll,done=false,ownedScript=null;
      function finish(error){if(done)return;done=true;clearTimeout(timer);clearInterval(poll);if(error){ownedScript?.remove();apiPromise=null;reject(error);}else resolve(root.YT);}
      const previous=root.onYouTubeIframeAPIReady;
      root.onYouTubeIframeAPIReady=function(){try{if(typeof previous==='function')previous();}finally{if(root.YT&&root.YT.Player)finish();}};
      poll=setInterval(function(){if(root.YT&&root.YT.Player)finish();},150);
      timer=setTimeout(function(){finish(new Error('YouTube 영상을 불러오지 못했어요. 인터넷 연결을 확인하고 다시 준비해 주세요.'));},18000);
      if(!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')){
        const script=document.createElement('script');ownedScript=script;script.src='https://www.youtube.com/iframe_api';script.async=true;
        script.onerror=function(){finish(new Error('YouTube 연결이 차단되었어요. 연결을 확인하거나 음원 파일 방식을 이용해 주세요.'));};
        document.head.appendChild(script);
      }
    });
    return apiPromise;
  }
  function clock(seconds){seconds=Math.max(0,Math.floor(seconds||0));return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');}
  function supported(){return Boolean(root.isSecureContext&&root.navigator?.mediaDevices?.getDisplayMedia&&root.AudioWorkletNode&&(root.AudioContext||root.webkitAudioContext));}
  function create(callbacks){
    const $=function(id){return document.getElementById(id);};
    let player=null,session=null,options=null,plan=null,phase='idle',token=0,readyTimer=null,tick=null,startPending=false,started=false,finishing=false,videoStart=0,lastVideo=null,lastTick=null,captureHandle=null,hasSignal=false,needsRetry=false,waitingSince=0,completionReason=null,startStage='idle',seekSettledAt=null,playAcknowledged=false;
    const panel=$('youtubeCapturePanel');
    function message(text,kind){$('youtubeCaptureStatus').textContent=text;$('youtubeCaptureStatus').dataset.state=kind||'idle';callbacks.onStatus?.(text,kind||'idle');}
    function plannedText(){return plan?(options.captureMode==='range'?'선택 구간 ':'곡 전체 ')+clock(plan.start)+'–'+clock(plan.end)+' · '+clock(plan.end-plan.start):options?.captureMode==='range'?'선택 구간 '+clock(options.rangeStart)+'–'+clock(options.rangeEnd):'곡 전체 · 처음부터 끝까지';}
    function render(){
      panel.dataset.phase=phase;
      $('youtubeCaptureConnect').disabled=phase!=='preview';
      $('youtubeCaptureStart').hidden=!needsRetry||started;
      $('youtubeCaptureStart').disabled=!needsRetry||!['connected','waiting'].includes(phase);
      $('youtubeCaptureStart').textContent='자동 시작 다시 시도';
      $('youtubeCaptureFinish').disabled=!started||finishing||!session||session.duration<1;
      $('youtubeCaptureRewind').hidden=true;
      $('youtubeCaptureBadge').textContent=({idle:'준비',loading:'영상 연결 중',preview:'영상 확인',connecting:'공유 선택 중',connected:'소리 연결됨',waiting:'시작 위치 맞추는 중',recording:'자동으로 듣는 중',paused:'재생 일시정지',finishing:'타브 분석 준비',complete:'수집 완료',error:'다시 확인'})[phase]||'준비';
      if($('youtubeCaptureRangeLabel'))$('youtubeCaptureRangeLabel').textContent=plannedText();
      const progress=$('youtubeCaptureProgress');if(progress){progress.max=plan?plan.end-plan.start:MAX_SECONDS;progress.value=session?.duration||0;}
    }
    function release(){
      clearTimeout(readyTimer);readyTimer=null;clearInterval(tick);tick=null;
      session?.cancel();session=null;
      try{player?.pauseVideo();player?.destroy();}catch(_){}player=null;
      if(captureHandle){try{root.navigator.mediaDevices.setCaptureHandleConfig({handle:'',exposeOrigin:false,permittedOrigins:[]});}catch(_){}captureHandle=null;}
    }
    function cancel(){token++;release();options=null;plan=null;started=false;finishing=false;startPending=false;needsRetry=false;completionReason=null;startStage='idle';seekSettledAt=null;playAcknowledged=false;phase='idle';panel.hidden=true;render();}
    function fail(error){
      const text=error?.message||'유튜브 소리를 받지 못했어요. 다시 시도해 주세요.';
      token++;release();phase='error';started=false;startPending=false;finishing=false;needsRetry=false;render();
      message(text,'error');callbacks.onError?.(new Error(text));
    }
    function title(){const value=player?.getVideoData?.()?.title;return typeof value==='string'&&value.trim()?value.trim().slice(0,80):options?.title||'유튜브 연습곡';}
    function position(){const value=Number(player?.getCurrentTime?.());return Number.isFinite(value)&&value>=0&&value<=86400?value:0;}
    function rangeOptions(next){
      if(next.captureMode!=='range')return {...next,captureMode:'full'};
      const start=next.rangeStart,end=next.rangeEnd;
      if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end>86400||end<=start)throw new Error('일부분만 만들기의 시작·끝 시간을 확인해 주세요. 끝 시간은 시작 시간보다 뒤여야 해요.');
      if(end-start<1)throw new Error('분석할 구간은 1초 이상으로 정해 주세요.');
      if(end-start>MAX_SECONDS)throw new Error('한 번에 분석할 구간은 8분까지예요. 시작·끝 시간을 다시 정해 주세요.');
      return {...next,captureMode:'range'};
    }
    function readPlan(required){
      const duration=Number(player?.getDuration?.());
      if(!Number.isFinite(duration)||duration<1||duration>86400){
        if(required)throw new Error('영상 길이를 아직 확인하지 못했어요. 영상에서 광고가 끝나고 곡이 재생되는지 확인한 뒤 소리를 연결해 주세요. 실시간 방송은 지원하지 않아요.');
        return null;
      }
      if(options.captureMode==='full'){
        if(duration>MAX_SECONDS)throw new Error('이 영상은 8분보다 길어요. 「일부분만 만들기」에서 8분 이내 구간을 정해 주세요. 전체 곡으로 표시하고 앞부분만 만들지는 않아요.');
        return {start:0,end:Math.min(duration,MAX_SECONDS),videoDuration:duration};
      }
      if(options.rangeStart>=duration||options.rangeEnd>duration+.05)throw new Error('선택한 구간이 영상 길이 '+clock(duration)+'를 넘어가요. 시작·끝 시간을 영상 안으로 정해 주세요.');
      return {start:options.rangeStart,end:Math.min(options.rangeEnd,duration),videoDuration:duration};
    }
    function ready(){
      clearTimeout(readyTimer);readyTimer=null;
      try{plan=readPlan(false);}catch(error){fail(error);return;}
      phase='preview';$('youtubeCaptureTitle').textContent=title();callbacks.onTitle?.(title());render();
      $('youtubeCaptureTime').textContent='0:00 / '+(plan?clock(plan.end-plan.start):'길이 확인 중');
      $('youtubeCaptureStartPosition').textContent=plannedText();
      message('광고가 끝나고 곡이 재생되는지 확인한 뒤 소리를 공유해 주세요. 연결하면 선택한 범위의 처음으로 이동해 끝까지 자동으로 만들어요.');
    }
    async function open(next){
      cancel();const current=token;phase='loading';panel.hidden=false;
      try{options=rangeOptions(next);}catch(error){fail(error);return;}
      render();$('youtubeCaptureTitle').textContent=next.title||'유튜브 곡 확인';$('youtubeCaptureTime').textContent='0:00 / 길이 확인 중';$('youtubeCaptureLevel').value=0;
      $('youtubeCaptureOriginal').href='https://www.youtube.com/watch?v='+next.videoId;
      $('youtubeCaptureStartPosition').textContent=plannedText();
      message('유튜브 영상을 준비하고 있어요. 기본은 곡 전체를 자동으로 만듭니다.');
      panel.scrollIntoView({behavior:'smooth',block:'nearest'});
      if(!supported()){fail(new Error('이 브라우저는 탭 소리 분석을 지원하지 않아요. PC Chrome·Edge에서 열거나 음원 파일 방식을 선택해 주세요.'));return;}
      try{
        const api=await loadPlayerApi();if(current!==token)return;
        $('youtubeCaptureStage').innerHTML='<div id="youtubeCapturePlayer"></div>';
        readyTimer=setTimeout(function(){if(current===token)fail(new Error('영상을 준비하지 못했어요. 다른 링크로 다시 시도하거나 음원 파일을 사용해 주세요.'));},18000);
        player=new api.Player('youtubeCapturePlayer',{host:'https://www.youtube-nocookie.com',width:'100%',height:'300',videoId:next.videoId,
          playerVars:{origin:root.location.origin,playsinline:1,rel:0,controls:1},
          events:{onReady:function(){if(current===token)ready();},
            onStateChange:function(event){if(current===token)stateChanged(event.data);},
            onPlaybackRateChange:function(event){if(current===token&&started&&Number(event.data)!==1)fail(new Error('듣는 중에는 재생 속도를 바꾸지 말아 주세요. 원래 속도 1배로 다시 시작해 주세요.'));},
            onAutoplayBlocked:function(){if(current===token&&startPending){needsRetry=true;render();message('브라우저가 자동 재생을 멈췄어요. 영상의 재생 버튼 또는 「자동 시작 다시 시도」를 누르면 정한 구간을 이어서 준비해요.');}},
            onError:function(event){if(current===token)fail(new Error('이 영상은 사이트 안에서 재생할 수 없어요 (YouTube '+event.data+'). 다른 영상 링크나 음원 파일을 선택해 주세요.'));}
          }});
      }catch(error){if(current===token)fail(error);}
    }
    function stateChanged(state){
      if(startPending){
        if(startStage==='pause'&&[0,2,5].includes(state))beginSeek();
        else if(startStage==='play'&&state===1){playAcknowledged=true;tryBeginRecording();}
        return;
      }
      if(!started||finishing||!session)return;
      if(state===0){finish('video-ended');return;}
      if(state===2||state===3){session.pause();phase='paused';lastVideo=null;lastTick=null;render();message(state===3?'버퍼링이 끝나면 자동으로 이어서 들어요. 대기 시간은 타브 길이에 넣지 않아요.':'영상이 일시정지됐어요. 다시 재생하면 선택한 끝까지 자동으로 이어집니다.');}
      else if(state===1){
        const expected=videoStart+session.duration;
        if(Math.abs(position()-expected)>1.5){fail(new Error('듣는 중 영상 위치가 바뀌었어요. 시작·끝 시간을 다시 정해서 만들어 주세요.'));return;}
        const current=token;session.resume().catch(function(error){if(current===token)fail(error);});phase='recording';lastVideo=position();lastTick=performance.now();render();message('선택한 끝 시간까지 소리를 받고, 타브를 자동으로 만들어요.');
      }
    }
    function progress(data){
      const duration=Math.max(0,Number(data.duration)||0),rms=Math.max(0,Number(data.rms)||0);
      if(started&&rms>0.0001)hasSignal=true;
      $('youtubeCaptureLevel').value=Math.min(1,Math.sqrt(rms)*3);
      $('youtubeCaptureTime').textContent=clock(duration)+' / '+clock(plan?plan.end-plan.start:MAX_SECONDS);render();
      if(started&&duration>20&&!hasSignal){fail(new Error('소리가 들어오지 않아요. 「베이스 연습실」 탭과 「탭 오디오 공유」를 선택하고 영상 음소거를 해제해 주세요.'));return;}
      callbacks.onProgress?.({duration,rms,recording:started,sourceStart:videoStart,targetDuration:plan?plan.end-plan.start:0});
    }
    async function connect(){
      if(phase!=='preview')return;const current=token;
      // Metadata checks are synchronous: the picker still runs in the click gesture.
      try{plan=readPlan(true);}catch(error){message(error.message,'error');return;}
      phase='connecting';render();message('「베이스 연습실」 탭과 「탭 오디오 공유」를 선택하세요. 연결하면 '+plannedText()+'를 자동으로 시작해요.');
      try{
        if(root.navigator.mediaDevices.setCaptureHandleConfig){
          captureHandle='bass-tab-'+(root.crypto?.randomUUID?.()||String(Date.now()));
          root.navigator.mediaDevices.setCaptureHandleConfig({handle:captureHandle,exposeOrigin:true,permittedOrigins:[root.location.origin]});
        }
        session=root.BassTabAudioCapture.create({stereo:options.stereo===true,maxSeconds:plan.end-plan.start,expectedHandle:captureHandle,
          onProgress:function(data){if(current===token)progress(data);},
          onEnded:function(result){if(current===token)complete(result,completionReason||'sharing-or-limit');},
          onError:function(error){if(current===token)fail(error);}});
        await session.connect();if(current!==token)return;
        await session.prepare?.();if(current!==token)return;
        phase='connected';hasSignal=false;render();requestStart();
      }catch(error){if(current===token)fail(error);}
    }
    function monitor(current){
      if(current!==token||finishing||!player||!session)return;
      if(startPending){
        settleStart();
        if(startPending&&performance.now()-waitingSince>45000)fail(new Error('선택한 시작 위치에서 재생되지 않았어요. 광고가 끝났는지 확인하고 다시 만들어 주세요.'));
        return;
      }
      if(!started||phase!=='recording')return;
      const now=performance.now(),time=position(),elapsed=(now-lastTick)/1000;
      if(lastVideo!==null&&(time<lastVideo-.08||time-lastVideo>Math.max(2,elapsed+1.2))){fail(new Error('듣는 중 영상 위치가 바뀌었어요. 시작·끝 시간을 다시 정해서 만들어 주세요.'));return;}
      lastVideo=time;lastTick=now;
      if(time>=plan.end)finish('range-end');
    }
    function requestStart(){
      if(!['connected','waiting'].includes(phase)||!session||started)return;
      if(Number(player.getPlaybackRate?.()||1)!==1){needsRetry=true;phase='connected';render();message('영상 재생 속도를 1배로 맞춘 뒤 「자동 시작 다시 시도」를 눌러 주세요.','error');return;}
      if(player.isMuted?.()||Number(player.getVolume?.())===0){needsRetry=true;phase='connected';render();message('영상의 음소거를 해제하고 「자동 시작 다시 시도」를 눌러 주세요.','error');return;}
      // IFrame getters cache state. A command is not an acknowledgement: first
      // wait for pause, then a settled seek while paused, then a fresh PLAYING
      // event from our new play command. Never accept cached preview PLAYING.
      startPending=true;startStage='pause';seekSettledAt=null;playAcknowledged=false;
      needsRetry=false;waitingSince=performance.now();phase='waiting';render();
      message(clock(plan.start)+'부터 자동으로 시작해요. '+clock(plan.end)+'에 도달하면 타브를 만듭니다.');
      const current=token;clearInterval(tick);tick=setInterval(function(){monitor(current);},100);
      const previousState=player.getPlayerState();player.pauseVideo();
      if(![1,3].includes(previousState)&&startStage==='pause')beginSeek();
    }
    function beginSeek(){
      if(!startPending||startStage!=='pause'||!player)return;
      startStage='seek';seekSettledAt=null;player.seekTo(plan.start,true);
    }
    function settleStart(){
      if(!startPending||!player)return;
      const state=player.getPlayerState();
      if(startStage==='pause'){
        if([0,2,5].includes(state))beginSeek();
        return;
      }
      if(startStage==='seek'){
        if(state===1){startStage='pause';seekSettledAt=null;player.pauseVideo();return;}
        if(![0,2,5].includes(state)||Math.abs(position()-plan.start)>.025){seekSettledAt=null;return;}
        if(seekSettledAt===null){seekSettledAt=performance.now();return;}
        if(performance.now()-seekSettledAt<100)return;
        startStage='play';playAcknowledged=false;player.playVideo();return;
      }
      if(startStage==='play'&&playAcknowledged)tryBeginRecording();
    }
    function tryBeginRecording(){
      if(!startPending||startStage!=='play'||!playAcknowledged||started||!session||!plan||player?.getPlayerState()!==1)return;
      const time=position();
      // IFrame seeks are asynchronous. Do not accidentally capture an old preview
      // position or an advertisement that has not reached the requested range.
      if(time<plan.start||time>plan.start+.5)return;
      beginRecording();
    }
    async function beginRecording(){
      if(!startPending||started||!session)return;
      const current=token,capturingSession=session;startPending=false;started=true;needsRetry=false;videoStart=position();lastVideo=videoStart;lastTick=performance.now();hasSignal=false;
      try{
        await capturingSession.start();
        if(current!==token||!started||finishing||session!==capturingSession||!player)return;
        if([2,3].includes(player.getPlayerState())){session.pause();phase='paused';lastVideo=null;lastTick=null;}else phase='recording';
        $('youtubeCaptureStartPosition').textContent=plannedText()+' · 끝나면 자동 분석';render();
        message('선택한 범위의 소리를 받고 있어요. 끝 시간에 도달하면 초급·중급·상급 타브를 자동으로 만들어요.');
      }catch(error){if(current===token&&started&&!finishing&&session===capturingSession)fail(error);}
    }
    async function finish(reason){
      if(!session||!started||finishing)return;completionReason=typeof reason==='string'?reason:'manual';finishing=true;phase='finishing';render();
      const current=token;try{const result=await session.finish();if(current===token)complete(result,completionReason);}catch(error){if(current===token)fail(error);}
    }
    function trimToRange(result){
      const count=Math.max(0,Math.floor((plan.end-videoStart)*result.sampleRate));
      if(result.samples.length<=count)return result;
      const samples=result.samples.slice(0,count),rightSamples=result.rightSamples?.slice(0,count);
      const bytes=root.BassTabAudioCapture.encodeWav(samples,result.sampleRate,rightSamples);
      const name=result.file?.name||'youtube-range.wav';
      const file=typeof root.File==='function'?new root.File([bytes],name,{type:'audio/wav'}):Object.assign(new root.Blob([bytes],{type:'audio/wav'}),{name,lastModified:Date.now()});
      return {...result,samples,rightSamples,file,duration:samples.length/result.sampleRate};
    }
    function complete(rawResult,reason){
      if(phase==='complete')return;
      let result;try{result=trimToRange(rawResult);}catch(error){fail(error);return;}
      if(result.duration<1){fail(new Error('선택한 구간의 소리가 1초보다 짧아요. 시작·끝 시간을 다시 정해 주세요.'));return;}
      finishing=true;startPending=false;started=false;clearInterval(tick);tick=null;
      const capturedTitle=title(),capturedOptions={...options},capturedStart=videoStart;
      const missedStartSeconds=Math.max(0,videoStart-plan.start);
      const missedEndSeconds=Math.max(0,plan.end-videoStart-result.duration);
      const completeRange=missedStartSeconds<=.025&&missedEndSeconds<=Math.max(.002,1/result.sampleRate);
      try{player?.pauseVideo();}catch(_){}
      phase='complete';render();
      message(completeRange?'선택한 범위를 다 들었어요. 초급·중급·상급 타브를 자동으로 분석합니다.':missedStartSeconds>.025?'영상 시작 응답이 늦어 앞부분 '+missedStartSeconds.toFixed(2)+'초를 받지 못했어요. 실제 받은 일부 구간만 타브로 만들어요.':'끝 시간 전에 소리 받기가 끝났어요. 받은 일부 구간 '+clock(result.duration)+'만 타브로 만들어요.');
      const response={...result,videoId:capturedOptions.videoId,title:capturedTitle,youtubeStart:capturedStart,
        captureMode:capturedOptions.captureMode,requestedStart:plan.start,requestedEnd:plan.end,completeRange,endedEarly:!completeRange,missedStartSeconds,missedEndSeconds,completionReason:reason||'sharing-or-limit'};
      release();
      const current=token;Promise.resolve().then(function(){if(current===token)return callbacks.onResult?.(response,capturedOptions);}).catch(function(error){if(current===token)fail(error);});
    }
    $('youtubeCaptureConnect').addEventListener('click',connect);
    $('youtubeCaptureStart').addEventListener('click',requestStart);
    $('youtubeCaptureFinish').addEventListener('click',function(){finish('manual');});
    $('youtubeCaptureCancel').addEventListener('click',function(){callbacks.onCancel?.();});
    root.addEventListener('pagehide',cancel);
    return {open,cancel,get active(){return !['idle','error','complete'].includes(phase);},get phase(){return phase;}};
  }
  root.BassYouTubeSource={create,supported,clock};
})(typeof globalThis!=='undefined'?globalThis:this);
