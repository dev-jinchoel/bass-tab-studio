'use strict';
const assert=require('node:assert/strict');
const Collection=require('../dist/collection-tools.js');
const checks=[];
function check(name,fn){fn();checks.push(name);}
const rows=[
 {id:'four',name:'연습 10',title:'원곡 A',stringCount:4,bars:12,bpm:120,hasAudio:false,savedAt:'2026-12-01T10:00:00Z'},
 {id:'six',name:'연습 2',title:'원곡 B',stringCount:6,bars:24,bpm:92,hasAudio:true,savedAt:'2026-12-02T10:00:00Z'},
 {id:'five',name:'밤 산책',title:'Walk',stringCount:5,bars:66,hasAudio:false,savedAt:'2026-12-03T10:00:00Z'},
 {id:'hidden',name:'숨긴 악보',stringCount:4,bars:8,trashedAt:'2026-12-03T11:00:00Z'}
];
check('Search combines Unicode-normalized words without treating them as HTML or regular expressions',()=>{
 assert.deepEqual(Collection.filterRows(rows,{query:' 원곡  Ｂ '}).map(r=>r.id),['six']);
 assert.deepEqual(Collection.filterRows(rows,{query:'wAlK',strings:'5'}).map(r=>r.id),['five']);
 assert.deepEqual(Collection.filterRows(rows,{query:'[.*'}),[]);
 assert.deepEqual(Collection.filterRows(null),[]);
});
check('String filtering and stable name/recent sorting exclude hidden projects without mutating the library',()=>{
 const original=JSON.stringify(rows);
 assert.deepEqual(Collection.filterRows(rows).map(r=>r.id),['five','six','four']);
 assert.deepEqual(Collection.filterRows(rows,{query:'연습',sort:'name'}).map(r=>r.id),['six','four']);
 for(const strings of ['4','5','6'])assert.ok(Collection.filterRows(rows,{strings}).every(r=>r.stringCount===Number(strings)));
 assert.equal(JSON.stringify(rows),original);
});

class Node {
 constructor(document,tag){this.ownerDocument=document;this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.attributes={};this.events=new Map();this.textContent='';this.className='';this.value='';this.disabled=false;this.classList={add:value=>{this.className+=' '+value;}};}
 append(...children){this.children.push(...children);for(const child of children){child.parentElement=this;if(this.tagName==='SELECT'&&this.children[0]===child)this.value=child.value;}}
 replaceChildren(...children){this.children=[];this.append(...children);}
 setAttribute(key,value){this.attributes[key]=String(value);}
 addEventListener(type,fn){if(!this.events.has(type))this.events.set(type,[]);this.events.get(type).push(fn);}
 fire(type){return Promise.all((this.events.get(type)||[]).map(fn=>fn({target:this})));}
 focus(){this.ownerDocument.focused=this;}
}
function doc(){const document={created:[],createElement(tag){const n=new Node(document,tag);this.created.push(n);return n;}};return document;}
function descendants(root,condition){return [root,...root.children.flatMap(child=>descendants(child,condition))].filter(condition);}
function byClass(root,value){return descendants(root,n=>n.className.split(/\s+/).includes(value));}
function fixture(){
 const document=doc(),host=document.createElement('div'),calls=[],listeners=new Set();
 let state={rows:rows.filter(r=>!r.trashedAt),activeId:'six',busy:false};
 const controller={getLibraryState:()=>structuredClone(state),openSaved:async id=>{calls.push(id);},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);}};
 const mounted=Collection.mountCollection(host,controller);
 return {document,host,calls,mounted,update(value){state={...state,...value};for(const fn of listeners)fn({type:'library',...structuredClone(state)});}};
}
(async()=>{
 const f=fixture();
 assert.equal(byClass(f.host,'collection-item').length,3);
 assert.equal(byClass(f.host,'is-current').filter(n=>n.tagName==='BUTTON').length,1);
 f.mounted.controls.search.value='연습';await f.mounted.controls.search.fire('input');
 f.mounted.controls.sort.value='name';await f.mounted.controls.sort.fire('change');
 assert.deepEqual(f.mounted.getVisibleRows().map(row=>row.id),['six','four']);
 f.mounted.controls.strings.value='4';await f.mounted.controls.strings.fire('change');
 assert.equal(byClass(f.host,'collection-item').length,1);
 await byClass(f.host,'collection-item')[0].fire('click');assert.deepEqual(f.calls,['four']);
 f.update({busy:true});
 const busyCard=byClass(f.host,'collection-item')[0];assert.equal(busyCard.disabled,true);
 await busyCard.fire('click');assert.deepEqual(f.calls,['four']);
 f.update({busy:false});assert.equal(f.mounted.controls.search.value,'연습');assert.equal(f.mounted.controls.strings.value,'4');
 checks.push('Rendered search/filter/sort controls open the selected actual project, preserve filters, and obey the controller busy guard');
 f.mounted.controls.search.value='없는 곡';await f.mounted.controls.search.fire('input');
 assert.equal(byClass(f.host,'collection-empty').length,1);
 const clear=byClass(f.host,'collection-empty')[0].children.find(n=>n.tagName==='BUTTON');
 await clear.fire('click');assert.equal(f.mounted.getVisibleRows().length,3);assert.equal(f.document.focused,f.mounted.controls.search);
 checks.push('No-result state resets only search filters and returns keyboard focus to search');
 const malicious={...rows[0],id:'unsafe-name',name:'<img src=x onerror=alert(1)>',title:''};
 f.update({rows:[malicious],activeId:null});
 assert.equal(byClass(f.host,'collection-name')[0].textContent,malicious.name);
 assert.equal(f.document.created.some(node=>node.tagName==='IMG'),false);
 f.mounted.dispose();f.update({rows:[]});assert.equal(byClass(f.host,'collection-item').length,1);
 checks.push('Imported names remain plain text and disposing the view unsubscribes updates');

 const document=doc(),host=document.createElement('div'),calls=[],listeners=new Set();
 let editor={busy:false,canUndo:false,canRedo:false,undoCount:0,redoCount:0,reviewBars:[2,4]};
 const ctrl={getEditorState:()=>editor,undoEdit(){calls.push('undo');},redoEdit(){calls.push('redo');},nextReviewBar(){calls.push('review');},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);}};
 const editorView=Collection.mountEditor(host,ctrl);
 const buttons=descendants(host,n=>n.tagName==='BUTTON');
 assert.equal(buttons[0].disabled,true);assert.equal(buttons[1].disabled,true);assert.equal(buttons[2].disabled,false);
 editor={...editor,canUndo:true,undoCount:1};for(const fn of listeners)fn({type:'editor',...editor});
 assert.equal(buttons[0].disabled,false);await buttons[0].fire('click');await buttons[2].fire('click');assert.deepEqual(calls,['undo','review']);
 for(const fn of listeners)fn({type:'editor',...editor,busy:true,canUndo:false,canRedo:false});assert.ok(buttons.every(button=>button.disabled));
 assert.doesNotMatch(descendants(host,()=>true).map(n=>n.textContent).join(' '),/정확도\s*\d+%/);
 editorView.dispose();
 checks.push('Review and history controls reflect the actual controller state without inventing transcription accuracy');
 console.log(JSON.stringify({passed:checks.length,checks},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
