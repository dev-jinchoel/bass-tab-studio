/* Per-browser TAB projects. Metadata, scores and optional audio use separate stores. */
(function(root,factory){
  'use strict';
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.BassTabLibrary=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  const DB_NAME='bass-practice-projects-v1',DB_VERSION=2,MAX_PROJECTS=100,MAX_BACKUP_BYTES=32*1024*1024;
  const STORES=['tabs','tabRecords','tabAudio'];
  function loopKey(score,id){
    const prefix=id?'bassroom.loops.project.1.'+id+'.':'bassroom.loops.1.';
    return prefix+JSON.stringify([score.videoId||score.title,score.kind,
      score.youtubeStart||0,score.firstDownbeat,score.bpm,score.meter,score.measures.length]);
  }
  function checkedLoops(rows,bars){
    if(!Array.isArray(rows)||rows.length>24||rows.some(r=>!r||!Number.isInteger(r.a)||
      !Number.isInteger(r.b)||r.a<1||r.b<r.a||r.b>bars))throw new Error('반복 구간은 악보 안의 마디로 최대 24개까지 저장할 수 있어요.');
    return rows.map(({a,b})=>({a,b}));
  }
  function readLoops(score,project){
    const value=root.localStorage?.getItem(loopKey(score,project?.id));
    const sameGrid=!project?.grid||project.grid===loopKey(score);
    const seed=sameGrid?(project?.savedLoops||[]):[];
    return checkedLoops(value==null?seed:JSON.parse(value),score.measures.length);
  }
  function create(environment={}){
    const idb=environment.indexedDB||root.indexedDB;
    const now=environment.now||(()=>new Date().toISOString());
    const makeId=environment.makeId||(()=>root.crypto?.randomUUID?.()||`tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,12)}`);
    let connection=null;
    function timed(promise,ms,message){
      let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),ms);})]).finally(()=>clearTimeout(timer));
    }
    function recordFor(input,id,existing){
      if(!input||input.format!=='bass-practice-project'||input.version!==1||!input.score||!Array.isArray(input.score.measures))throw new Error('저장할 악보 데이터가 올바르지 않아요.');
      const savedAt=now(),name=String(input.name||input.score.title||'내 베이스 악보').trim().slice(0,80)||'내 베이스 악보';
      const record={format:'bass-practice-project',version:1,id,name,score:input.score,analysis:input.analysis||null,settings:input.settings||null,playback:input.playback||null,sourceName:typeof input.sourceName==='string'?input.sourceName.slice(0,240):null,savedAt,createdAt:existing?.createdAt||savedAt};
      if(input.beforeManualEdit)record.beforeManualEdit=input.beforeManualEdit;
      if(input.savedLoops!==undefined)record.savedLoops=checkedLoops(input.savedLoops,input.score.measures.length);
      return record;
    }
    function metadata(record,hasAudio,trashedAt=null){return {id:record.id,name:record.name,title:String(record.score.title||'').slice(0,80),savedAt:record.savedAt,createdAt:record.createdAt,stringCount:record.score.tuning?.length||4,bpm:record.score.bpm,bars:record.score.measures.length,hasAudio,sourceName:record.sourceName,trashedAt};}
    function ready(){
      if(connection)return connection;
      connection=timed(new Promise((resolve,reject)=>{
        if(!idb){reject(new Error('이 브라우저에서는 악보 보관함을 사용할 수 없어요. JSON 파일로 백업해 주세요.'));return;}
        const request=idb.open(DB_NAME,DB_VERSION);
        request.onupgradeneeded=()=>{
          const db=request.result,tx=request.transaction;
          for(const name of STORES)if(!db.objectStoreNames.contains(name))db.createObjectStore(name);
          // Keep the old store untouched. A deterministic ID makes migration idempotent.
          if(db.objectStoreNames.contains('projects')){
            const previous=tx.objectStore('projects').get('latest');
            previous.onsuccess=()=>{
              const data=previous.result;if(!data?.score||data.format!=='bass-practice-project'||data.version!==1)return;
              try{
                const record=recordFor(data,'legacy-latest');
                if(data.savedAt)record.savedAt=String(data.savedAt);
                const hasAudio=Boolean(data.audioFile);
                tx.objectStore('tabRecords').put(record,record.id);
                tx.objectStore('tabs').put(metadata(record,hasAudio),record.id);
                if(hasAudio)tx.objectStore('tabAudio').put(data.audioFile,record.id);
              }catch(_){} // Invalid legacy data remains intact in its original store.
            };
          }
        };
        request.onerror=()=>reject(request.error||new Error('악보 보관함을 열지 못했어요.'));
        request.onblocked=()=>reject(new Error('다른 연습실 탭을 닫은 뒤 보관함을 다시 열어주세요.'));
        request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>{db.close();connection=null;};resolve(db);};
      }),10000,'악보 보관함을 여는 데 너무 오래 걸려요. 페이지를 새로고침해 주세요.').catch(error=>{connection=null;throw error;});
      return connection;
    }
    async function transaction(stores,mode,run){
      const db=await ready();return timed(new Promise((resolve,reject)=>{
        let value,failed=false;const tx=db.transaction(stores,mode);
        const fail=error=>{if(failed)return;failed=true;try{tx.abort();}catch(_){}reject(error||new Error('악보 저장을 완료하지 못했어요.'));};
        tx.oncomplete=()=>{if(!failed)resolve(value);};tx.onerror=()=>fail(tx.error);tx.onabort=()=>fail(tx.error);
        try{run(tx,v=>{value=v;},fail);}catch(error){fail(error);}
      }),15000,'악보 보관함이 응답하지 않아요. 현재 악보를 JSON으로 백업해 주세요.');
    }
    function list({includeTrash=false}={}){
      return transaction(['tabs'],'readonly',(tx,done)=>{const r=tx.objectStore('tabs').getAll();r.onsuccess=()=>done(r.result.filter(row=>includeTrash||!row.trashedAt).sort((a,b)=>String(b.savedAt).localeCompare(String(a.savedAt))));});
    }
    function get(id){
      return transaction(STORES,'readonly',(tx,done,fail)=>{
        const r=tx.objectStore('tabRecords').get(id),m=tx.objectStore('tabs').get(id),a=tx.objectStore('tabAudio').get(id);let pending=3;
        const finish=()=>{if(--pending)return;if(!r.result||!m.result||m.result.trashedAt){done(null);return;}done({...r.result,audioFile:a.result||null});};
        r.onsuccess=finish;m.onsuccess=finish;a.onsuccess=finish;
        r.onerror=m.onerror=a.onerror=()=>fail(new Error('저장한 악보를 읽지 못했어요.'));
      });
    }
    function save(input,{id=null,saveAudio=false}={}){
      const newId=id||makeId();
      if(typeof newId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(newId))return Promise.reject(new Error('악보 저장 번호가 올바르지 않아요.'));
      return transaction(STORES,'readwrite',(tx,done,fail)=>{
        const meta=tx.objectStore('tabs'),r=meta.getAll();
        r.onsuccess=()=>{
          try{
            const existing=r.result.find(row=>row.id===newId),count=r.result.filter(row=>!row.trashedAt).length;
            if(!id&&existing)throw new Error('새 악보 번호가 중복됐어요. 다시 저장해 주세요.');
            if((!existing||existing.trashedAt)&&count>=MAX_PROJECTS)throw new Error('최대 100곡까지 보관할 수 있어요. 필요 없는 악보를 보관함에서 숨기거나 백업해 주세요.');
            const record=recordFor(input,newId,existing),hasAudio=Boolean(saveAudio&&input.audioFile);
            tx.objectStore('tabRecords').put(record,newId);meta.put(metadata(record,hasAudio),newId);
            if(hasAudio)tx.objectStore('tabAudio').put(input.audioFile,newId);else tx.objectStore('tabAudio').delete(newId);
            done(metadata(record,hasAudio));
          }catch(error){fail(error);}
        };
      });
    }
    function saveMany(inputs){
      if(!Array.isArray(inputs)||!inputs.length||inputs.length>MAX_PROJECTS)return Promise.reject(new Error('한 번에 1–100곡의 악보를 가져올 수 있어요.'));
      return transaction(STORES,'readwrite',(tx,done,fail)=>{
        const store=tx.objectStore('tabs'),r=store.getAll();r.onsuccess=()=>{
          try{
            if(r.result.filter(row=>!row.trashedAt).length+inputs.length>MAX_PROJECTS)throw new Error('가져온 악보를 더하면 100곡을 넘어요. 보관함을 먼저 정리해 주세요.');
            const result=[],used=new Set(r.result.map(row=>row.id));
            for(const input of inputs){let id=makeId();if(used.has(id))throw new Error('악보 번호가 중복됐어요. 다시 시도해 주세요.');used.add(id);const record=recordFor({...input,savedLoops:input.savedLoops===undefined?[]:input.savedLoops},id),meta=metadata(record,false);tx.objectStore('tabRecords').put(record,id);store.put(meta,id);result.push(meta);}
            done(result);
          }catch(error){fail(error);}
        };
      });
    }
    function trash(id,value=true){
      return transaction(['tabs'],'readwrite',(tx,done,fail)=>{const store=tx.objectStore('tabs'),r=store.getAll();r.onsuccess=()=>{
        const row=r.result.find(item=>item.id===id);if(!row){done(false);return;}
        if(!value&&row.trashedAt&&r.result.filter(item=>!item.trashedAt).length>=MAX_PROJECTS){fail(new Error('복원하면 100곡을 넘어요. 다른 악보를 먼저 숨겨주세요.'));return;}
        store.put({...row,trashedAt:value?now():null},id);done(true);
      };});
    }
    async function exportAll(){
      return transaction(['tabs','tabRecords'],'readonly',(tx,done,fail)=>{
        const rows=tx.objectStore('tabs').getAll();rows.onsuccess=()=>{
          const ids=rows.result.filter(row=>!row.trashedAt).map(row=>row.id),projects=[];let pending=ids.length,total=0;
          if(!pending){done({format:'bass-tab-library',version:1,exportedAt:now(),projects});return;}
          for(const id of ids){const r=tx.objectStore('tabRecords').get(id);r.onsuccess=()=>{
            try{if(r.result){const {id:ignore,...record}=r.result;record.savedLoops=readLoops(record.score,record.savedLoops===undefined?null:r.result);
              total+=JSON.stringify(record).length*3;if(total>MAX_BACKUP_BYTES)throw new Error('전체 백업이 너무 커요. 악보를 하나씩 프로젝트 파일로 저장해 주세요.');projects.push(record);}
              if(--pending===0){
                const backup={format:'bass-tab-library',version:1,exportedAt:now(),projects};
                if(new Blob([JSON.stringify(backup,null,2)]).size>MAX_BACKUP_BYTES)throw new Error('전체 백업이 32 MB를 넘어요. 악보를 개별 프로젝트로 저장해 주세요.');
                done(backup);
              }}catch(error){fail(error);}
          };}
        };
      });
    }
    return {ready,list,get,save,saveMany,trash,restore:id=>trash(id,false),exportAll};
  }
  return {...create(),create,loopKey,readLoops,dbName:DB_NAME,version:DB_VERSION,maxProjects:MAX_PROJECTS,maxBackupBytes:MAX_BACKUP_BYTES};
});
