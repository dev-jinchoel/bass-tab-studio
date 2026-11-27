// Transactional IndexedDB-boundary tests. Browser QA separately covers actual storage.
'use strict';
const assert=require('node:assert/strict');
const library=require('../dist/tab-library.js');
const clone=value=>value===undefined?undefined:structuredClone(value);

class FakeDB {
  constructor(){this.version=1;this.stores=new Map([['projects',new Map()]]);this.reads=[];this.failWrite=false;this.objectStoreNames={contains:name=>this.stores.has(name)};}
  createObjectStore(name){this.stores.set(name,new Map());this.upgrade?.maps.set(name,new Map());}
  close(){}
  transaction(names,mode='readonly'){return new Transaction(this,Array.isArray(names)?names:[names],mode);}
}
class Transaction {
  constructor(db,names,mode){this.db=db;this.names=names;this.mode=mode;this.pending=0;this.finished=false;this.maps=new Map(names.map(name=>[name,new Map(db.stores.get(name)||[])]));queueMicrotask(()=>this.complete());}
  objectStore(name){
    if(!this.maps.has(name))this.maps.set(name,new Map(this.db.stores.get(name)||[]));
    const rows=this.maps.get(name),request=(operation,write=false)=>{
      const result={};this.pending++;
      queueMicrotask(()=>{
        if(this.finished)return;
        try{
          if(write&&this.db.failWrite){this.db.failWrite=false;throw new Error('QuotaExceededError');}
          result.result=operation();result.onsuccess?.();
        }catch(error){this.error=error;result.error=error;result.onerror?.();this.abort();}
        this.pending--;queueMicrotask(()=>this.complete());
      });return result;
    };
    return {
      get:key=>request(()=>{this.db.reads.push({store:name,method:'get'});return clone(rows.get(key));}),
      getAll:()=>request(()=>{this.db.reads.push({store:name,method:'getAll'});return [...rows.values()].map(clone);}),
      put:(value,key)=>request(()=>{rows.set(key,clone(value));return key;},true),
      delete:key=>request(()=>rows.delete(key),true)
    };
  }
  complete(){if(this.finished||this.pending)return;this.finished=true;if(this.mode!=='readonly')for(const [name,rows]of this.maps)this.db.stores.set(name,rows);this.oncomplete?.();this.afterComplete?.();}
  abort(){if(this.finished)return;this.finished=true;this.onabort?.();}
}
function environment(legacy){
  const db=new FakeDB();if(legacy)db.stores.get('projects').set('latest',clone(legacy));
  let ids=0,clock=0;
  const indexedDB={open(name,version){
    assert.equal(name,library.dbName);const request={result:db};
    queueMicrotask(()=>{
      if(version>db.version){const tx=new Transaction(db,[...db.stores.keys()],'versionchange');request.transaction=tx;db.upgrade=tx;tx.afterComplete=()=>{db.version=version;db.upgrade=null;request.onsuccess?.();};request.onupgradeneeded?.();}
      else request.onsuccess?.();
    });return request;
  }};
  const api=library.create({indexedDB,makeId:()=>`test-${++ids}`,now:()=>new Date(Date.UTC(2026,10,27,0,0,clock++)).toISOString()});
  return {api,db,indexedDB};
}
function project(title='곡',stringCount=4){return {format:'bass-practice-project',version:1,name:title,score:{title,tuning:Array.from({length:stringCount},(_,i)=>23+i*5),bpm:120,measures:[{index:1}]},analysis:{duration:1,events:[]},settings:{stringCount},playback:{source:'local',offsets:{local:.35,youtube:-.1},tempo:96,level:'advanced'},audioFile:new Blob(['original audio'],{type:'audio/wav'}),sourceName:'song.wav'};}
const checks=[];
async function check(name,fn){await fn();checks.push(name);}
(async()=>{
  await check('Legacy latest project migrates without altering its source store or dropping audio',async()=>{
    const old=project('이전 악보'),{api,db}=environment(old);await api.ready();
    const rows=await api.list();assert.equal(rows.length,1);assert.equal(rows[0].id,'legacy-latest');assert.equal(rows[0].hasAudio,true);
    const restored=await api.get('legacy-latest');assert.equal(await restored.audioFile.text(),'original audio');assert.equal(restored.playback.offsets.local,.35);
    assert.equal(db.stores.get('projects').get('latest').score.title,'이전 악보');
  });
  await check('Same-title projects receive independent IDs; only explicit ID saves overwrite',async()=>{
    const {api}=environment();const a=await api.save(project('동일 제목')),b=await api.save(project('동일 제목',6));
    assert.notEqual(a.id,b.id);assert.equal((await api.list()).length,2);
    const changed=project('이름 변경');await api.save(changed,{id:a.id});
    assert.equal((await api.get(a.id)).name,'이름 변경');assert.equal((await api.get(b.id)).score.tuning.length,6);
  });
  await check('Picker reads metadata only; selected project retrieves audio on demand',async()=>{
    const {api,db}=environment();const row=await api.save(project(),{saveAudio:true});db.reads=[];
    await api.list();assert(db.reads.every(read=>read.store==='tabs'));
    const restored=await api.get(row.id);assert(restored.audioFile instanceof Blob);assert.equal(await restored.audioFile.text(),'original audio');
  });
  await check('Optional audio storage is explicit and dropping stored audio leaves score intact',async()=>{
    const {api}=environment();const row=await api.save(project(),{saveAudio:true});assert.equal((await api.get(row.id)).audioFile.size,14);
    await api.save(project(),{id:row.id,saveAudio:false});const saved=await api.get(row.id);
    assert.equal(saved.audioFile,null);assert.equal(saved.score.title,'곡');
  });
  await check('A write failure rolls back metadata, score and audio without replacing the old project',async()=>{
    const {api,db}=environment();const row=await api.save(project('원본'),{saveAudio:true});db.failWrite=true;
    await assert.rejects(api.save(project('실패한 수정'),{id:row.id,saveAudio:false}));
    const restored=await api.get(row.id);assert.equal(restored.score.title,'원본');assert(restored.audioFile);
  });
  await check('Soft hide and restore retain all data across a new library instance',async()=>{
    const {api,indexedDB}=environment();const row=await api.save(project('보관할 곡'),{saveAudio:true});await api.trash(row.id);
    assert.equal((await api.list()).length,0);assert.equal(await api.get(row.id),null);assert.equal((await api.list({includeTrash:true}))[0].trashedAt!==null,true);
    const reopened=library.create({indexedDB});await reopened.restore(row.id);assert.equal((await reopened.list()).length,1);assert.equal(await(await reopened.get(row.id)).audioFile.text(),'original audio');
  });
  await check('Library backup excludes recordings and imports atomically as fresh independent projects',async()=>{
    const {api,db}=environment();await api.save(project('A'),{saveAudio:true});await api.save(project('B',5),{saveAudio:true});
    db.reads=[];const backup=await api.exportAll();assert.equal(backup.projects.length,2);assert(backup.projects.every(p=>!('audioFile'in p)&&!('id'in p)));assert(db.reads.every(read=>read.store!=='tabAudio'));
    const imported=await api.saveMany(backup.projects);assert.equal(imported.length,2);assert.equal((await api.list()).length,4);assert(imported.every(p=>!p.hasAudio));
    db.failWrite=true;await assert.rejects(api.saveMany([project('실패1'),project('실패2')]));assert.equal((await api.list()).length,4);
  });
  await check('Active-project capacity is enforced for creation, batch import and undo',async()=>{
    const {api}=environment();const rows=await api.saveMany(Array.from({length:100},(_,i)=>project(`곡${i}`)));
    await assert.rejects(api.save(project('101번째')),/100곡/);await assert.rejects(api.saveMany([project('추가')]),/100곡/);
    await api.trash(rows[0].id);await api.save(project('대체'));await assert.rejects(api.restore(rows[0].id),/100곡/);
    assert.equal((await api.list()).length,100);assert.equal((await api.list({includeTrash:true})).length,101);
  });
  console.log(JSON.stringify({passed:checks.length,checks},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
