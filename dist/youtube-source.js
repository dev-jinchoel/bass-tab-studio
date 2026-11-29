/* User-selected tab audio input. The original YouTube player stays visible. */
(function(root){
  'use strict';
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
    let player=null,session=null,options=null,phase='idle',token=0,readyTimer=null,tick=null,startPending=false,started=false,finishing=false,videoStart=0,lastVideo=null,lastTick=null,captureHandle=null,hasSignal=false;
    const panel=$('youtubeCapturePanel');
    function message(text,kind){$('youtubeCaptureStatus').textContent=text;$('youtubeCaptureStatus').dataset.state=kind||'idle';callbacks.onStatus?.(text,kind||'idle');}
    function render(){
      panel.dataset.phase=phase;
      $('youtubeCaptureConnect').disabled=phase!=='preview';
      $('youtubeCaptureStart').disabled=phase!=='connected';
      $('youtubeCaptureFinish').disabled=!started||finishing||!session||session.duration<1;
      $('youtubeCaptureRewind').disabled=!['preview','connected'].includes(phase);
      $('youtubeCaptureBadge').textContent=({idle:'준비',loading:'영상 연결 중',preview:'영상 확인',connecting:'공유 선택 중',connected:'소리 연결됨',waiting:'재생 기다리는 중',recording:'듣는 중',paused:'재생 일시정지',finishing:'타브 분석 준비',complete:'수집 완료',error:'다시 확인'})[phase]||'준비';
    }
    function release(){
      clearTimeout(readyTimer);readyTimer=null;clearInterval(tick);tick=null;
      session?.cancel();session=null;
      try{player?.pauseVideo();player?.destroy();}catch(_){}player=null;
      if(captureHandle){try{root.navigator.mediaDevices.setCaptureHandleConfig({handle:'',exposeOrigin:false,permittedOrigins:[]});}catch(_){}captureHandle=null;}
    }
    function cancel(){token++;release();options=null;started=false;finishing=false;startPending=false;phase='idle';panel.hidden=true;render();}
    function fail(error){
      const text=error?.message||'유튜브 소리를 받지 못했어요. 다시 시도해 주세요.';
      token++;release();phase='error';started=false;startPending=false;finishing=false;render();
      message(text,'error');callbacks.onError?.(new Error(text));
    }
    function title(){const value=player?.getVideoData?.()?.title;return typeof value==='string'&&value.trim()?value.trim().slice(0,80):options?.title||'유튜브 연습곡';}
    function position(){const value=Number(player?.getCurrentTime?.());return Number.isFinite(value)&&value>=0&&value<=86400?value:0;}
    function ready(){clearTimeout(readyTimer);readyTimer=null;phase='preview';$('youtubeCaptureTitle').textContent=title();callbacks.onTitle?.(title());render();message('영상의 재생 버튼으로 곡을 확인하세요. 광고가 끝나면 이 탭의 소리를 연결해 주세요.');}
    async function open(next){
      cancel();options={...next};const current=token;phase='loading';panel.hidden=false;render();
      $('youtubeCaptureTitle').textContent=next.title||'유튜브 곡 확인';$('youtubeCaptureTime').textContent='0:00 / 최대 8:00';$('youtubeCaptureLevel').value=0;
      $('youtubeCaptureOriginal').href='https://www.youtube.com/watch?v='+next.videoId;
      $('youtubeCaptureStartPosition').textContent='원하는 구간에서 시작할 수 있어요.';
      message('유튜브 영상을 준비하고 있어요. 파일 선택 없이 탭 소리로 분석합니다.');
      panel.scrollIntoView({behavior:'smooth',block:'nearest'});
      if(!supported()){fail(new Error('이 브라우저는 탭 소리 분석을 지원하지 않아요. PC Chrome·Edge에서 열거나 음원 파일 방식을 선택해 주세요.'));return;}
      try{
        const api=await loadPlayerApi();if(current!==token)return;
        $('youtubeCaptureStage').innerHTML='<div id="youtubeCapturePlayer"></div>';
        readyTimer=setTimeout(function(){if(current===token)fail(new Error('영상을 준비하지 못했어요. 다른 링크로 다시 시도하거나 음원 파일을 사용해 주세요.'));},18000);
        player=new api.Player('youtubeCapturePlayer',{host:'https://www.youtube-nocookie.com',width:'100%',height:'300',videoId:next.videoId,
          playerVars:{origin:root.location.origin,playsinline:1,rel:0,controls:1},
          events:{onReady:function(){if(current===token)ready();},
            onStateChange:function(event){if(current!==token)return;stateChanged(event.data);},
            onPlaybackRateChange:function(event){if(current===token&&started&&Number(event.data)!==1)fail(new Error('듣는 중에는 재생 속도를 바꾸지 말아 주세요. 원래 속도 1배로 다시 시작해 주세요.'));},
            onAutoplayBlocked:function(){if(current===token)message('영상 안의 재생 버튼을 직접 눌러 주세요. 곡이 재생되면 소리를 받기 시작해요.');},
            onError:function(event){if(current===token)fail(new Error('이 영상은 사이트 안에서 재생할 수 없어요 (YouTube '+event.data+'). 다른 영상 링크나 음원 파일을 선택해 주세요.'));}
          }});
      }catch(error){if(current===token)fail(error);}
    }
    function stateChanged(state){
      if(startPending&&state===1){beginRecording();return;}
      if(!started||finishing||!session)return;
      if(state===0){finish();return;}
      if(state===2||state===3){session.pause();phase='paused';lastVideo=null;lastTick=null;render();message(state===3?'영상이 다시 재생되기를 기다리고 있어요. 버퍼링 시간은 타브 길이에 넣지 않아요.':'영상이 멈춰 있어요. 다시 재생하면 이어서 듣습니다.');}
      else if(state===1){
        const expected=videoStart+session.duration;
        if(Math.abs(position()-expected)>1.5){fail(new Error('듣는 중 영상 위치가 바뀌었어요. 음원과 악보 시간을 맞추려면 원하는 위치에서 다시 시작해 주세요.'));return;}
        const current=token;session.resume().catch(function(error){if(current===token)fail(error);});phase='recording';lastVideo=position();lastTick=performance.now();render();message('소리를 받고 있어요. 원하는 구간이 끝나면 「여기까지 타브 만들기」를 누르세요.');
      }
    }
    function progress(data){
      const duration=Math.max(0,Number(data.duration)||0),rms=Math.max(0,Number(data.rms)||0);
      if(rms>0.0001)hasSignal=true;
      $('youtubeCaptureLevel').value=Math.min(1,Math.sqrt(rms)*3);
      $('youtubeCaptureTime').textContent=clock(duration)+' / 최대 8:00';render();
      if(started&&duration>20&&!hasSignal){fail(new Error('소리가 들어오지 않아요. 「베이스 연습실」 탭과 「탭 오디오 공유」를 선택하고 영상 음소거를 해제해 주세요.'));return;}
      callbacks.onProgress?.({duration,rms,recording:started,sourceStart:videoStart});
    }
    async function connect(){
      if(phase!=='preview')return;const current=token;
      phase='connecting';render();message('공유 창에서 「베이스 연습실」 탭을 고르고 「탭 오디오 공유」를 켜 주세요.');
      try{
        if(root.navigator.mediaDevices.setCaptureHandleConfig){
          captureHandle='bass-tab-'+(root.crypto?.randomUUID?.()||String(Date.now()));
          root.navigator.mediaDevices.setCaptureHandleConfig({handle:captureHandle,exposeOrigin:true,permittedOrigins:[root.location.origin]});
        }
        session=root.BassTabAudioCapture.create({maxSeconds:480,expectedHandle:captureHandle,
          onProgress:function(data){if(current===token)progress(data);},
          onEnded:function(result){if(current===token)complete(result);},
          onError:function(error){if(current===token)fail(error);}});
        // connect() invokes the picker before any asynchronous work.
        await session.connect();if(current!==token)return;
        phase='connected';hasSignal=false;render();
        message('소리가 연결됐어요. 광고가 끝나고 곡의 원하는 위치가 재생될 때 「현재 위치부터 듣기 시작」을 누르세요.');
      }catch(error){if(current===token)fail(error);}
    }
    function requestStart(){
      if(phase!=='connected'||!session)return;
      if(Number(player.getPlaybackRate?.()||1)!==1){message('영상 재생 속도를 1배로 맞춘 다음 시작해 주세요.','error');return;}
      if(player.isMuted?.()||Number(player.getVolume?.())===0){message('영상의 음소거를 해제하고 소리가 들리는지 확인한 뒤 시작해 주세요.','error');return;}
      startPending=true;phase='waiting';render();
      if(player.getPlayerState()===1)beginRecording();
      else{message('영상이 재생되면 시작해요. 영상 안의 재생 버튼을 눌러 주세요.');player.playVideo();}
    }
    async function beginRecording(){
      if(!startPending||started||!session)return;
      const current=token;startPending=false;started=true;videoStart=position();lastVideo=videoStart;lastTick=performance.now();hasSignal=false;
      try{
        await session.start();if(current!==token)return;
        if([2,3].includes(player.getPlayerState())){session.pause();phase='paused';lastVideo=null;lastTick=null;}else phase='recording';$('youtubeCaptureStartPosition').textContent='원본 영상 '+clock(videoStart)+'부터 듣고 있어요.';render();
        message('소리를 받고 있어요. 전체 곡은 끝까지, 일부 구간은 「여기까지 타브 만들기」를 누르세요.');
        tick=setInterval(function(){
          if(current!==token||!started||finishing||phase!=='recording'||!player)return;
          const now=performance.now(),time=position(),elapsed=(now-lastTick)/1000;
          if(lastVideo!==null&&(time<lastVideo-.7||time-lastVideo>Math.max(2,elapsed+1.2))){fail(new Error('듣는 중 영상 위치가 바뀌었어요. 원하는 구간으로 이동한 뒤 다시 시작해 주세요.'));return;}
          lastVideo=time;lastTick=now;
        },300);
      }catch(error){if(current===token)fail(error);}
    }
    async function finish(){
      if(!session||!started||finishing)return;finishing=true;phase='finishing';render();
      const current=token;try{const result=await session.finish();if(current===token)complete(result);}catch(error){if(current===token)fail(error);}
    }
    function complete(result){
      if(phase==='complete')return;finishing=true;startPending=false;started=false;clearInterval(tick);tick=null;
      const capturedTitle=title(),capturedOptions={...options},capturedStart=videoStart;
      try{player?.pauseVideo();}catch(_){}
      phase='complete';render();
      message('소리 받기를 마쳤어요. 이 구간으로 초급·중급·상급 타브를 분석합니다.');
      const response={...result,videoId:capturedOptions.videoId,title:capturedTitle,youtubeStart:capturedStart};
      // Keep the permission lifetime bounded; only the resulting local WAV remains.
      release();
      const current=token;Promise.resolve().then(function(){if(current===token)return callbacks.onResult?.(response,capturedOptions);}).catch(function(error){if(current===token)fail(error);});
    }
    $('youtubeCaptureConnect').addEventListener('click',connect);
    $('youtubeCaptureStart').addEventListener('click',requestStart);
    $('youtubeCaptureFinish').addEventListener('click',finish);
    $('youtubeCaptureCancel').addEventListener('click',function(){callbacks.onCancel?.();});
    $('youtubeCaptureRewind').addEventListener('click',function(){if(!['preview','connected'].includes(phase))return;player.seekTo(0,true);player.playVideo();message('곡 처음으로 이동했어요. 광고가 끝나고 곡이 재생되는지 확인한 뒤 듣기를 시작하세요.');});
    root.addEventListener('pagehide',cancel);
    return {open,cancel,get active(){return !['idle','error','complete'].includes(phase);},get phase(){return phase;}};
  }
  root.BassYouTubeSource={create,supported,clock};
})(typeof globalThis!=='undefined'?globalThis:this);
