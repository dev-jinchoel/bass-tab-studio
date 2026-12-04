/* User-approved browser-tab audio -> bounded local PCM/WAV. No upload or microphone access. */
(function(root,factory){
  'use strict';
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.BassTabAudioCapture=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  const MAX_SECONDS=480,MAX_SAMPLE_RATE=22050;
  function abortError(){const error=new Error('탭 소리 연결을 취소했어요.');error.name='AbortError';return error;}
  function safeCall(fn,value){if(typeof fn==='function')try{fn(value);}catch(_){} }
  function support(){return Boolean(root.isSecureContext!==false&&root.navigator?.mediaDevices?.getDisplayMedia&&(root.AudioContext||root.webkitAudioContext)&&root.AudioWorkletNode);}
  function readableError(error){
    if(error?.name==='AbortError')return error;
    const messages={
      NotAllowedError:'탭 소리 공유가 허용되지 않았어요. 다시 연결한 뒤 베이스 연습실 탭과 ‘탭 오디오 공유’를 선택해 주세요.',
      NotFoundError:'공유할 탭의 소리를 찾지 못했어요. PC Chrome 또는 Edge에서 다시 시도해 주세요.',
      NotReadableError:'브라우저가 탭 소리를 읽지 못했어요. 공유 중인 다른 프로그램을 확인하고 다시 시도해 주세요.',
      InvalidStateError:'‘탭 소리 연결’ 버튼을 직접 눌러 시작해 주세요.',
      SecurityError:'이 브라우저 설정에서는 탭 소리 공유가 제한돼요. PC Chrome 또는 Edge에서 사이트를 직접 열어 주세요.'
    };
    return messages[error?.name]?new Error(messages[error.name]):error instanceof Error?error:new Error('탭 소리를 연결하지 못했어요. 다시 시도해 주세요.');
  }
  function encodeWav(samples,sampleRate,right=null){
    const channels=right?2:1;
    if(right&&(!(right instanceof Float32Array)||right.length!==samples.length))throw new Error('스테레오 채널 길이가 맞지 않아요.');
    if(!(samples instanceof Float32Array)||!Number.isInteger(sampleRate)||sampleRate<8000||sampleRate>44100||samples.length>sampleRate*MAX_SECONDS)throw new Error('녹음한 오디오 정보가 올바르지 않아요.');
    const bytes=new ArrayBuffer(44+samples.length*2*channels),view=new DataView(bytes);
    const text=(offset,value)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));};
    text(0,'RIFF');view.setUint32(4,36+samples.length*2*channels,true);text(8,'WAVE');text(12,'fmt ');
    view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,channels,true);
    view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*2*channels,true);view.setUint16(32,2*channels,true);view.setUint16(34,16,true);
    text(36,'data');view.setUint32(40,samples.length*2*channels,true);
    const pcm=value=>{
      const n=Number.isFinite(value)?Math.max(-1,Math.min(1,value)):0;
      return Math.round(n*(n<0?32768:32767));
    };
    for(let i=0;i<samples.length;i++){
      const offset=44+i*channels*2;
      view.setInt16(offset,pcm(samples[i]),true);
      if(right)view.setInt16(offset+2,pcm(right[i]),true);
    }
    return bytes;
  }
  class Session {
    constructor(options={}){
      const max=options.maxSeconds===undefined?MAX_SECONDS:Number(options.maxSeconds);
      if(!Number.isFinite(max)||max<1||max>MAX_SECONDS)throw new Error('듣기 길이는 1–480초 사이로 선택해 주세요.');
      this.options=options;this.maxSeconds=max;this._state='idle';this._epoch=0;
      this._stream=null;this._context=null;this._source=null;this._node=null;this._chunks=[];
      this._frames=0;this._reportedFrames=0;this._sampleRate=MAX_SAMPLE_RATE;this._lastRms=0;this._lastPeak=0;
      this._connectPromise=null;this._finishPromise=null;this._complete=null;this._finishTimer=null;this._tracks=[];
      this._onEndedDelivered=false;this._onErrorDelivered=false;this._limit=false;this._result=null;
    }
    get state(){return this._state;}
    get duration(){return Math.max(this._frames,this._reportedFrames)/this._sampleRate;}
    get connected(){return ['ready','recording','paused'].includes(this._state);}
    get recording(){return this._state==='recording';}
    connect(){
      if(this.connected)return Promise.resolve(this);
      if(this._state==='connecting')return this._connectPromise;
      if(this._state!=='idle')return Promise.reject(abortError());
      if(!support())return Promise.reject(new Error('이 환경은 탭 소리 입력을 지원하지 않아요. PC Chrome 또는 Edge에서 열거나 음원 파일을 선택해 주세요.'));
      this._state='connecting';const epoch=this._epoch;let permission;
      // This call must happen before any await, directly in the user's click handler.
      try{permission=root.navigator.mediaDevices.getDisplayMedia({video:{displaySurface:'browser'},audio:{suppressLocalAudioPlayback:false},preferCurrentTab:true,selfBrowserSurface:'include',systemAudio:'exclude',surfaceSwitching:'exclude',monitorTypeSurfaces:'exclude'});}
      catch(error){this._state='error';return Promise.reject(readableError(error));}
      this._connectPromise=Promise.resolve(permission).then(async stream=>{
        if(epoch!==this._epoch){for(const track of stream.getTracks())track.stop();throw abortError();}
        this._stream=stream;
        const audio=stream.getAudioTracks(),video=stream.getVideoTracks();
        if(!audio.length||audio.every(track=>track.readyState==='ended'))throw new Error('탭 소리가 공유되지 않았어요. ‘Chrome/Edge 탭’에서 베이스 연습실을 고르고 ‘탭 오디오 공유’를 켜 주세요.');
        if(!video.length)throw new Error('공유할 베이스 연습실 탭을 선택해 주세요.');
        const surface=video[0].getSettings?.().displaySurface;
        if(surface&&surface!=='browser')throw new Error('창이나 전체 화면 대신 ‘Chrome/Edge 탭’에서 베이스 연습실 탭을 선택해 주세요.');
        if(this.options.expectedHandle&&typeof video[0].getCaptureHandle==='function'){
          const handle=video[0].getCaptureHandle();
          if(handle?.handle!==this.options.expectedHandle)throw new Error('다른 탭이 선택됐어요. 다시 연결해서 영상이 보이는 베이스 연습실 탭을 선택해 주세요.');
        }
        this._tracks=stream.getTracks().map(track=>{
          const ended=()=>this._trackEnded();track.addEventListener('ended',ended);return {track,ended};
        });
        const Context=root.AudioContext||root.webkitAudioContext;
        const context=this._context=new Context({sampleRate:this.options.stereo?44100:MAX_SAMPLE_RATE});
        if(!context.audioWorklet?.addModule)throw new Error('이 브라우저는 탭 소리를 분석기에 연결할 수 없어요. PC Chrome 또는 Edge를 최신 버전으로 열어 주세요.');
        this._sampleRate=Math.min(this.options.stereo?44100:MAX_SAMPLE_RATE,Math.round(context.sampleRate));
        if(this._sampleRate<8000)throw new Error('이 기기의 오디오 설정을 사용할 수 없어요. 다른 브라우저에서 다시 시도해 주세요.');
        const base=root.document?.baseURI||root.location?.href;
        const moduleUrl=new URL('./tab-audio-worklet.js?v=20261204-stereo',base).href;
        await context.audioWorklet.addModule(moduleUrl);
        if(epoch!==this._epoch)throw abortError();
        const node=this._node=new root.AudioWorkletNode(context,'bass-tab-audio-capture',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],processorOptions:{stereo:this.options.stereo===true,recordSampleRate:this._sampleRate,maxFrames:Math.floor(this._sampleRate*this.maxSeconds)}});
        node.port.onmessage=event=>this._message(event.data||{});
        node.onprocessorerror=()=>this._fail(new Error('탭 소리를 처리하는 중 문제가 생겼어요. 다시 연결해 주세요.'));
        this._source=context.createMediaStreamSource(stream);this._source.connect(node);
        // The processor writes only zeros to its output. Connecting it keeps the
        // audio graph active without replaying the captured audio or creating echo.
        node.connect(context.destination);
        this._state='ready';this._progress();return this;
      }).catch(async error=>{
        await this._cleanup();if(this._state!=='cancelled')this._state='error';
        throw epoch!==this._epoch?abortError():readableError(error);
      });
      return this._connectPromise;
    }
    async prepare(){
      // Resume the audio graph before asking an external player to start. This
      // avoids losing opening notes while the AudioContext is waking up.
      if(this._state!=='ready')throw new Error('먼저 베이스 연습실 탭의 소리를 연결해 주세요.');
      const epoch=this._epoch;await this._resumeContext();
      if(epoch!==this._epoch)throw abortError();
      return this;
    }
    async start(){
      if(this._state!=='ready')throw new Error('먼저 베이스 연습실 탭의 소리를 연결해 주세요.');
      const epoch=this._epoch;this._chunks=[];this._frames=0;this._reportedFrames=0;this._limit=false;
      this._state='recording';this._node.port.postMessage({type:'start'});
      try{await this._resumeContext();if(epoch!==this._epoch)throw abortError();this._progress();return this;}
      catch(error){if(this._state!=='cancelled')this._fail(readableError(error));throw error;}
    }
    pause(){
      if(this._state!=='recording')return;
      this._state='paused';this._node?.port.postMessage({type:'pause'});this._progress();
    }
    async resume(){
      if(this._state!=='paused')return this;
      const epoch=this._epoch;this._state='recording';this._node?.port.postMessage({type:'resume'});
      try{await this._resumeContext();if(epoch!==this._epoch)throw abortError();this._progress();return this;}
      catch(error){if(this._state!=='cancelled')this._fail(readableError(error));throw error;}
    }
    async _resumeContext(){
      const context=this._context;if(!context||context.state==='closed')throw abortError();
      if(context.state!=='suspended')return;
      let timer;
      try{await Promise.race([context.resume(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('브라우저에서 소리를 시작하지 못했어요. 소리 공유를 다시 연결해 주세요.')),8000);})]);}
      finally{clearTimeout(timer);}
    }
    _progress(){safeCall(this.options.onProgress,{duration:this.duration,rms:this._lastRms,peak:this._lastPeak,state:this._state,maxSeconds:this.maxSeconds});}
    _message(message){
      if(['cancelled','finished','error'].includes(this._state))return;
      if(message.type==='chunk'&&message.samples instanceof Float32Array){
        const remaining=Math.max(0,Math.floor(this.maxSeconds*this._sampleRate)-this._frames);
        if(remaining){const chunk=message.samples.length<=remaining?message.samples:message.samples.slice(0,remaining);this._chunks.push({left:chunk,right:message.right?.subarray(0,chunk.length)});this._frames+=chunk.length;}
      } else if(message.type==='meter'){
        this._lastRms=Number.isFinite(message.rms)?Math.max(0,message.rms):0;this._lastPeak=Number.isFinite(message.peak)?Math.max(0,message.peak):0;
        if(Number.isFinite(message.frames))this._reportedFrames=Math.min(Math.floor(this.maxSeconds*this._sampleRate),Math.max(0,message.frames));
        if(this._state!=='finishing')this._progress();
      } else if(message.type==='complete'){
        this._complete?.();
      } else if(message.type==='limit'){
        this._limit=true;this._autoFinish();
      }
    }
    _trackEnded(){
      if(['finishing','finished','cancelled','error'].includes(this._state))return;
      // Ask the worklet to flush its tail before deciding whether the captured
      // segment is long enough; UI meters can trail by a tenth of a second.
      if(['recording','paused'].includes(this._state))this._autoFinish();
      else this._fail(new Error('탭 소리 공유가 끝났어요. 다시 연결한 뒤 곡을 1초 이상 들어 주세요.'));
    }
    _autoFinish(){
      if(!['recording','paused'].includes(this._state))return;
      this.finish().then(result=>{if(this._state==='finished'&&!this._onEndedDelivered){this._onEndedDelivered=true;safeCall(this.options.onEnded,result);}}).catch(error=>{if(error?.name!=='AbortError')this._fail(readableError(error));});
    }
    finish(){
      if(this._finishPromise)return this._finishPromise;
      if(!['recording','paused'].includes(this._state))return Promise.reject(this._state==='cancelled'?abortError():new Error('곡의 소리를 먼저 1초 이상 들어 주세요.'));
      this._state='finishing';const epoch=this._epoch;
      this._finishPromise=(async()=>{
        let recovered=false;
        if(!this._limit)await new Promise((resolve,reject)=>{
          this._complete=()=>{clearTimeout(this._finishTimer);this._finishTimer=null;this._complete=null;resolve();};
          this._finishReject=reject;
          this._finishTimer=setTimeout(()=>{recovered=true;this._complete?.();},3000);
          this._node.port.postMessage({type:'finish'});
        });
        this._finishReject=null;if(epoch!==this._epoch)throw abortError();
        if(this._frames<this._sampleRate)throw new Error('들은 소리가 너무 짧아요. 곡을 1초 이상 들은 뒤 악보를 만들어 주세요.');
        const samples=new Float32Array(this._frames),rightSamples=this.options.stereo?new Float32Array(this._frames):null;
        let cursor=0,peak=0,energy=0;
        for(const {left,right} of this._chunks){
          samples.set(left,cursor);
          if(rightSamples)rightSamples.set(right||left,cursor);
          for(let i=0;i<left.length;i++){
            const l=left[i],r=right?.[i]??l;
            peak=Math.max(peak,Math.abs(l),Math.abs(r));energy+=(l*l+r*r)*.5;
          }
          cursor+=left.length;
        }
        this._chunks=[];
        if(peak<1e-7)throw new Error('들은 구간에 소리가 없어요. 영상의 음소거를 해제하고 ‘탭 오디오 공유’가 켜져 있는지 확인해 주세요.');
        const bytes=encodeWav(samples,this._sampleRate,rightSamples),name=`tab-audio-${Date.now()}.wav`;
        const file=typeof root.File==='function'?new root.File([bytes],name,{type:'audio/wav'}):Object.assign(new root.Blob([bytes],{type:'audio/wav'}),{name,lastModified:Date.now()});
        const result={samples,rightSamples,sampleRate:this._sampleRate,duration:samples.length/this._sampleRate,file,peak,rms:Math.sqrt(energy/samples.length),recovered};
        await this._cleanup();if(epoch!==this._epoch)throw abortError();
        this._state='finished';this._reportedFrames=this._frames;this._result=result;this._progress();return result;
      })().catch(async error=>{await this._cleanup();this._chunks=[];if(this._state!=='cancelled')this._state='error';throw error;});
      return this._finishPromise;
    }
    cancel(){
      if(this._state==='cancelled')return;
      this._epoch++;this._state='cancelled';this._chunks=[];this._frames=0;this._reportedFrames=0;this._result=null;
      try{this._node?.port.postMessage({type:'cancel'});}catch(_){}
      clearTimeout(this._finishTimer);this._finishTimer=null;this._complete=null;
      this._finishReject?.(abortError());this._finishReject=null;void this._cleanup();
    }
    _fail(error){
      if(['cancelled','finished'].includes(this._state)||this._onErrorDelivered)return;
      this._onErrorDelivered=true;this.cancel();this._state='error';safeCall(this.options.onError,error);
    }
    async _cleanup(){
      clearTimeout(this._finishTimer);this._finishTimer=null;
      for(const {track,ended} of this._tracks)try{track.removeEventListener('ended',ended);}catch(_){}
      this._tracks=[];
      if(this._stream){for(const track of this._stream.getTracks())try{track.stop();}catch(_){}this._stream=null;}
      try{this._source?.disconnect();}catch(_){}this._source=null;
      if(this._node){try{this._node.port.onmessage=null;this._node.onprocessorerror=null;this._node.disconnect();this._node.port.close();}catch(_){}this._node=null;}
      const context=this._context;this._context=null;
      if(context&&context.state!=='closed')try{await context.close();}catch(_){}
    }
  }
  return {create:options=>new Session(options),isSupported:support,encodeWav,maxSeconds:MAX_SECONDS,version:'1.0.0'};
});
