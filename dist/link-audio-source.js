/* Optional link-audio service client. Job tokens live only for one request. */
(function(root,factory){
  'use strict';
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.BassLinkAudioSource=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  const MAX_SECONDS=480,MAX_AUDIO_BYTES=22050*2*MAX_SECONDS+65536,MAX_JSON_BYTES=65536;
  const abortError=()=>Object.assign(new Error('링크 자동 분석을 취소했어요.'),{name:'AbortError'});
  const fail=message=>{throw new Error(message);};
  const text=(value,fallback)=>typeof value==='string'&&value.trim()?value.trim().slice(0,400):fallback;
  function normalizeBaseUrl(value){
    if(value===undefined||value===null||String(value).trim()==='')return '';
    if(typeof value!=='string'||value.length>2048||/%|\\/.test(value))fail('자동 분석 서버 주소가 올바르지 않아요.');
    let url;try{url=new URL(value.trim());}catch(_){fail('자동 분석 서버 주소가 올바르지 않아요.');}
    const loopback=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
    if((url.protocol!=='https:'&&!(url.protocol==='http:'&&loopback))||url.username||url.password||url.search||url.hash||/%|\\/.test(url.pathname))fail('자동 분석 서버는 인증정보·쿼리가 없는 HTTPS 주소여야 해요.');
    return url.href.replace(/\/+$/,'')+'/';
  }
  function configuration(value){try{const baseUrl=normalizeBaseUrl(value);return {baseUrl,configured:Boolean(baseUrl),error:''};}catch(error){return {baseUrl:'',configured:false,error:error.message};}}
  function requestOptions(value){
    if(!value||typeof value.videoId!=='string'||!/^[A-Za-z0-9_-]{11}$/.test(value.videoId))fail('유튜브 동영상 주소가 올바르지 않아요.');
    const captureMode=value.captureMode??'full';
    if(!['full','range'].includes(captureMode))fail('분석 범위를 다시 선택해 주세요.');
    const result={videoId:value.videoId,captureMode};
    if(captureMode==='range'){
      const {rangeStart,rangeEnd}=value;
      if(!Number.isFinite(rangeStart)||!Number.isFinite(rangeEnd)||rangeStart<0||rangeEnd>86400||rangeEnd-rangeStart<1||rangeEnd-rangeStart>MAX_SECONDS)fail('분석 구간은 1초 이상 8분 이내로 정해 주세요.');
      Object.assign(result,{rangeStart,rangeEnd});
    }
    return result;
  }
  function resultMetadata(value,requested){
    if(!value||value.videoId!==requested.videoId||value.captureMode!==requested.captureMode||value.contentType!=='audio/wav')fail('서버가 요청한 곡과 다른 음원 정보를 반환했어요.');
    const {duration,youtubeStart,rangeStart,rangeEnd}=value;
    if(!Number.isFinite(duration)||duration<1||duration>MAX_SECONDS||!Number.isFinite(youtubeStart)||!Number.isFinite(rangeStart)||!Number.isFinite(rangeEnd)||rangeStart<0||rangeEnd>86400||Math.abs(youtubeStart-rangeStart)>.002||Math.abs(rangeEnd-rangeStart-duration)>.05)fail('서버가 반환한 음원 길이·시작 위치가 올바르지 않아요.');
    if(requested.captureMode==='full'&&(rangeStart!==0||youtubeStart!==0))fail('전체 곡의 시작 위치가 0초가 아니에요.');
    if(requested.captureMode==='range'&&(Math.abs(rangeStart-requested.rangeStart)>.002||Math.abs(rangeEnd-requested.rangeEnd)>.05))fail('서버가 선택한 구간과 다른 음원을 반환했어요.');
    return {videoId:value.videoId,title:text(value.title,'유튜브 연습곡').slice(0,80),duration,youtubeStart,captureMode:value.captureMode,rangeStart,rangeEnd,contentType:'audio/wav'};
  }
  function validateWav(bytes,duration){
    if(bytes.byteLength<44)fail('서버에서 받은 WAV 파일이 비어 있거나 손상됐어요.');
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),tag=offset=>String.fromCharCode(...bytes.subarray(offset,offset+4));
    if(tag(0)!=='RIFF'||tag(8)!=='WAVE'||view.getUint32(4,true)+8>bytes.length)fail('서버에서 올바른 WAV 파일을 받지 못했어요.');
    let format=false,dataLength=0;
    for(let offset=12;offset+8<=bytes.length;){
      const type=tag(offset),length=view.getUint32(offset+4,true),start=offset+8;
      if(start+length>bytes.length)fail('서버에서 받은 WAV 파일이 중간에 끊겼어요.');
      if(type==='fmt '){
        if(length<16||view.getUint16(start,true)!==1||view.getUint16(start+2,true)!==1||view.getUint32(start+4,true)!==22050||view.getUint32(start+8,true)!==44100||view.getUint16(start+12,true)!==2||view.getUint16(start+14,true)!==16)fail('서버 WAV 형식이 지원하는 모노 22050 Hz PCM16과 달라요.');
        format=true;
      }
      if(type==='data'){if(dataLength)fail('서버 WAV에 중복 오디오 구간이 있어요.');dataLength=length;}
      offset=start+length+(length%2);
    }
    if(!format||!dataLength||dataLength%2||Math.abs(dataLength/44100-duration)>.05)fail('실제 음원 길이가 서버의 구간 정보와 달라요.');
  }
  function create(options={}){
    const baseUrl=normalizeBaseUrl(options.baseUrl);
    if(!baseUrl)fail('링크 자동 분석 서버가 아직 연결되지 않았어요.');
    const fetcher=options.fetch||root.fetch?.bind(root),timers=options.timers||root;
    if(!fetcher||!root.AbortController)fail('이 브라우저에서 링크 자동 분석을 사용할 수 없어요.');
    // Reserve five seconds for best-effort server cleanup within the ten-minute bound.
    const requestMs=Math.min(60000,Math.max(1,options.requestTimeoutMs??30000)),healthMs=Math.min(90000,Math.max(1,options.healthTimeoutMs??90000)),totalMs=Math.min(595000,Math.max(1,options.totalTimeoutMs??595000)),pollMs=Math.min(5000,Math.max(1,options.pollIntervalMs??1200));
    const check=signal=>{if(signal?.aborted)throw signal.reason instanceof Error?signal.reason:abortError();};
    function endpoint(path){
      const url=new URL(path,baseUrl);
      if(url.origin!==new URL(baseUrl).origin||!url.href.startsWith(baseUrl))fail('자동 분석 서버의 응답 주소가 올바르지 않아요.');
      return url.href;
    }
    async function bytes(response,limit,signal){
      const announced=response.headers.get('content-length');
      if(announced!==null&&(!/^\d+$/.test(announced)||Number(announced)>limit))fail('서버 응답이 허용된 크기를 넘어요.');
      if(!response.body?.getReader)fail('이 브라우저에서 서버 응답을 안전하게 읽을 수 없어요.');
      const reader=response.body.getReader(),chunks=[];let length=0;
      try{while(true){check(signal);const part=await reader.read();check(signal);if(part.done)break;length+=part.value.byteLength;if(length>limit)fail('서버 응답이 허용된 크기를 넘어요.');chunks.push(part.value);}}
      finally{try{await reader.cancel();}catch(_){}reader.releaseLock();}
      const output=new Uint8Array(length);let offset=0;for(const chunk of chunks){output.set(chunk,offset);offset+=chunk.byteLength;}return output;
    }
    async function request(path,init,signal,read,timeout=requestMs){
      check(signal);const controller=new root.AbortController();
      const aborted=()=>controller.abort(signal.reason||abortError());signal?.addEventListener('abort',aborted,{once:true});
      const timer=timers.setTimeout(()=>controller.abort(new Error('자동 분석 서버 응답 시간이 초과됐어요.')),timeout);
      try{
        const response=await fetcher(endpoint(path),{...init,signal:controller.signal,credentials:'omit',cache:'no-store',redirect:'error',mode:'cors'});
        check(controller.signal);return await read(response,controller.signal);
      }catch(error){check(controller.signal);throw error;}
      finally{timers.clearTimeout(timer);signal?.removeEventListener('abort',aborted);}
    }
    async function json(path,init,signal,timeout=requestMs){
      return request(path,init,signal,async(response,requestSignal)=>{
        const body=await bytes(response,MAX_JSON_BYTES,requestSignal);let value;
        try{value=JSON.parse(new TextDecoder().decode(body));}catch(_){fail('자동 분석 서버에서 올바른 응답을 받지 못했어요.');}
        if(!response.ok)fail(text(value?.error?.message,`자동 분석 요청을 완료하지 못했어요 (${response.status}).`));
        return value;
      },timeout);
    }
    function sleep(signal){return new Promise((resolve,reject)=>{
      check(signal);let timer;const aborted=()=>{timers.clearTimeout(timer);reject(signal.reason instanceof Error?signal.reason:abortError());};
      timer=timers.setTimeout(()=>{signal.removeEventListener('abort',aborted);resolve();},pollMs);signal.addEventListener('abort',aborted,{once:true});
    });}
    async function fetchAudio(value,{signal,onProgress}={}){
      const requested=requestOptions(value),controller=new root.AbortController();let jobId='',token='';
      const aborted=()=>controller.abort(signal.reason||abortError());signal?.addEventListener('abort',aborted,{once:true});
      const deadline=timers.setTimeout(()=>controller.abort(new Error('링크 자동 처리 시간이 10분을 넘었어요. 나중에 다시 시도해 주세요.')),totalMs);
      const report=(status,progress,message)=>{check(controller.signal);onProgress?.({status,progress:Number.isFinite(progress)&&progress>=0&&progress<=1?progress:null,message});};
      try{
        check(signal);report('connecting',null,'링크 자동 분석 서버를 확인하고 있어요. 서버가 시작 중이면 최대 90초 정도 기다려요.');
        // The initial GET may wake an idle host. Keep every other request bounded
        // by its ordinary timeout and never retry a job-creating POST automatically.
        const health=await json('health',{method:'GET'},controller.signal,healthMs);
        if(health?.status!=='ok'||health.protocol!==1||!Number.isFinite(health.maxDuration)||health.maxDuration<1)fail('연결된 서버가 이 사이트의 자동 분석 규격을 지원하지 않아요.');
        if(requested.captureMode==='range'&&requested.rangeEnd-requested.rangeStart>health.maxDuration)fail('선택한 구간이 서버의 분석 길이 제한을 넘어요.');
        const started=await json('v1/jobs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(requested)},controller.signal);
        if(typeof started?.jobId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(started.jobId))jobId=started.jobId;
        if(typeof started?.token==='string'&&/^[A-Za-z0-9._~-]{16,512}$/.test(started.token))token=started.token;
        if(!jobId||!token||started.status!=='queued')fail('자동 분석 작업 번호가 올바르지 않아요.');
        const path='v1/jobs/'+encodeURIComponent(jobId),headers={Authorization:'Bearer '+token};
        report('queued',null,'자동 처리 순서를 기다리고 있어요.');
        while(true){
          const update=await json(path,{method:'GET',headers},controller.signal);check(controller.signal);
          if(update?.jobId!==jobId||!['queued','fetching','converting','ready','error','cancelled'].includes(update.status))fail('자동 분석 작업 상태가 올바르지 않아요.');
          if(update.status==='error')fail(text(update.message||update.error?.message,'서버에서 이 영상의 소리를 준비하지 못했어요.'));
          if(update.status==='cancelled')throw abortError();
          if(update.status==='ready'){
            const metadata=resultMetadata(update.result,requested);
            report('downloading',null,'분석할 음원을 이 기기로 받고 있어요.');
            const audio=await request(path+'/audio',{method:'GET',headers},controller.signal,async(response,requestSignal)=>{
              if(!response.ok)fail(`준비한 음원을 받지 못했어요 (${response.status}).`);
              if(response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='audio/wav')fail('서버에서 WAV 음원 대신 다른 내용을 반환했어요.');
              const data=await bytes(response,MAX_AUDIO_BYTES,requestSignal);validateWav(data,metadata.duration);return new root.Blob([data],{type:'audio/wav'});
            });
            check(controller.signal);return {...metadata,file:audio};
          }
          report(update.status,update.progress,text(update.message,{queued:'자동 처리 순서를 기다리고 있어요.',fetching:'링크의 음원을 준비하고 있어요.',converting:'분석 가능한 음원으로 변환하고 있어요.'}[update.status]));
          await sleep(controller.signal);
        }
      }finally{
        timers.clearTimeout(deadline);signal?.removeEventListener('abort',aborted);
        if(jobId&&token){try{await request('v1/jobs/'+encodeURIComponent(jobId),{method:'DELETE',headers:{Authorization:'Bearer '+token}},null,async response=>{await response.body?.cancel();},5000);}catch(_){}token='';}
      }
    }
    return {fetchAudio};
  }
  return {configuration,normalizeBaseUrl,create};
});
