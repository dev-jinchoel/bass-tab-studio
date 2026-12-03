/* Searchable per-browser score collection and reversible measure editing controls. */
(function(root,factory){
  'use strict';
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.BassCollectionTools=api;
  if(root.document){
    if(root.document.readyState==='loading')root.document.addEventListener('DOMContentLoaded',()=>api.mount());
    else api.mount();
  }
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  const normalize=value=>String(value??'').normalize('NFKC').toLocaleLowerCase('ko').trim();
  function filterRows(rows,{query='',strings='all',sort='recent'}={}){
    const words=normalize(query).split(/\s+/).filter(Boolean),stringCount=Number(strings);
    const result=(Array.isArray(rows)?rows:[]).filter(row=>{
      if(!row||row.trashedAt)return false;
      if([4,5,6].includes(stringCount)&&Number(row.stringCount)!==stringCount)return false;
      const name=normalize(String(row.name||'')+' '+String(row.title||''));
      return words.every(word=>name.includes(word));
    });
    const byName=(a,b)=>String(a.name||a.title||'').localeCompare(String(b.name||b.title||''),'ko',{numeric:true,sensitivity:'base'});
    const byRecent=(a,b)=>String(b.savedAt||'').localeCompare(String(a.savedAt||''));
    result.sort((a,b)=>(sort==='name'?byName(a,b)||byRecent(a,b):byRecent(a,b)||byName(a,b))||String(a.id).localeCompare(String(b.id)));
    return result;
  }
  function node(document,tag,className,text){
    const element=document.createElement(tag);
    if(className)element.className=className;
    if(text!==undefined)element.textContent=text;
    return element;
  }
  function option(document,value,label){const element=node(document,'option','',label);element.value=value;return element;}
  function button(document,className,label,action){
    const element=node(document,'button',className,label);element.type='button';element.addEventListener('click',action);return element;
  }
  function openWorkspace(view){
    if(typeof root.CustomEvent==='function')root.dispatchEvent(new root.CustomEvent('bass-open-workspace',{detail:{view}}));
  }
  function savedDate(value){
    const date=new Date(value);
    if(!Number.isFinite(date.getTime()))return '저장한 악보';
    return new Intl.DateTimeFormat('ko-KR',{month:'short',day:'numeric',timeZone:'Asia/Seoul'}).format(date)+' 저장';
  }
  function mountCollection(host,controller){
    if(!host||host.dataset.collectionMounted==='true')return null;
    host.dataset.collectionMounted='true';
    const document=host.ownerDocument||root.document;
    let state=controller.getLibraryState(),filters={query:'',strings:'all',sort:'recent'};
    const controls=node(document,'div','collection-controls');
    const searchLabel=node(document,'label','collection-search','곡 이름으로 찾기');
    const search=node(document,'input');search.type='search';search.id='collectionSearch';search.placeholder='저장한 곡 검색';search.autocomplete='off';search.maxLength=100;
    searchLabel.htmlFor=search.id;searchLabel.append(search);
    const stringsLabel=node(document,'label','collection-filter','사용하는 베이스');
    const strings=node(document,'select');strings.id='collectionStrings';stringsLabel.htmlFor=strings.id;
    [['all','모든 현'],['4','4현'],['5','5현'],['6','6현']].forEach(([value,label])=>strings.append(option(document,value,label)));stringsLabel.append(strings);
    const sortLabel=node(document,'label','collection-sort','정렬');
    const sort=node(document,'select');sort.id='collectionSort';sortLabel.htmlFor=sort.id;
    [['recent','최근 저장순'],['name','이름순']].forEach(([value,label])=>sort.append(option(document,value,label)));sortLabel.append(sort);
    controls.append(searchLabel,stringsLabel,sortLabel);
    const summary=node(document,'p','collection-summary');summary.id='collectionSummary';summary.setAttribute('role','status');summary.setAttribute('aria-live','polite');
    const list=node(document,'div','collection-list');list.id='collectionList';list.setAttribute('role','list');list.setAttribute('aria-label','저장된 악보 검색 결과');
    host.append(controls,summary,list);
    function render(){
      const rows=filterRows(state.rows,filters);
      summary.textContent=state.rows.length?rows.length+'곡 표시 · 전체 '+state.rows.length+'곡':'이 브라우저에 나만의 악보를 모아 보세요.';
      list.replaceChildren();
      if(!rows.length){
        const empty=node(document,'div','collection-empty');
        empty.append(node(document,'strong','',state.rows.length?'조건에 맞는 악보가 없어요.':'첫 번째 악보를 만들어 보세요.'),node(document,'p','',state.rows.length?'곡 이름을 짧게 입력하거나 현 선택을 바꿔 보세요.':'음원을 분석하거나 현재 예시곡을 저장하면 여기에서 바로 꺼낼 수 있어요.'));
        if(state.rows.length)empty.append(button(document,'button button-quiet','검색 조건 지우기',()=>{filters={...filters,query:'',strings:'all'};search.value='';strings.value='all';render();search.focus();}));
        else empty.append(button(document,'button button-outline','새 곡 만들기',()=>openWorkspace('create')));
        list.append(empty);return;
      }
      for(const row of rows){
        const item=node(document,'div','collection-list-item');item.setAttribute('role','listitem');
        const open=button(document,'collection-item','',async()=>{if(state.busy)return;await controller.openSaved(row.id);});
        open.disabled=Boolean(state.busy);open.dataset.projectId=row.id;open.setAttribute('aria-label',String(row.name||row.title||'저장한 악보')+' · '+row.stringCount+'현 악보 열기');
        const mark=node(document,'span','collection-art',String(row.stringCount||4));mark.setAttribute('aria-hidden','true');
        const copy=node(document,'span','collection-copy');copy.append(node(document,'strong','collection-name',row.name||row.title||'내 베이스 악보'));
        const meta=[row.stringCount+'현',row.bars+'마디'];if(Number.isFinite(row.bpm))meta.push(row.bpm+' BPM');meta.push(savedDate(row.savedAt));copy.append(node(document,'span','collection-meta',meta.join(' · ')));
        const badges=node(document,'span','collection-badges');
        if(row.id===state.activeId){open.classList.add('is-current');open.setAttribute('aria-current','true');badges.append(node(document,'span','collection-badge is-current','열려 있음'));}
        badges.append(node(document,'span','collection-badge',row.hasAudio?'음원 함께 보관':'악보만 보관'));
        open.append(mark,copy,badges);item.append(open);list.append(item);
      }
    }
    search.addEventListener('input',()=>{filters.query=search.value;render();});
    strings.addEventListener('change',()=>{filters.strings=strings.value;render();});
    sort.addEventListener('change',()=>{filters.sort=sort.value;render();});
    const unsubscribe=controller.subscribe(event=>{if(event.type==='library'){state=event;render();}});
    render();
    return {render,dispose:unsubscribe,controls:{search,strings,sort},getVisibleRows:()=>filterRows(state.rows,filters)};
  }
  function mountEditor(host,controller){
    if(!host||host.dataset.editorMounted==='true')return null;
    host.dataset.editorMounted='true';
    const document=host.ownerDocument||root.document,actions=node(document,'div','editor-tools-actions');
    const undo=button(document,'button button-quiet','수정 되돌리기',()=>controller.undoEdit());undo.id='undoMeasureBtn';
    const redo=button(document,'button button-quiet','다시 적용',()=>controller.redoEdit());redo.id='redoMeasureBtn';
    const review=button(document,'button button-outline','검토할 마디 찾기',()=>controller.nextReviewBar());review.id='nextReviewBarBtn';
    const count=node(document,'span','editor-review-count');count.id='editorReviewCount';count.setAttribute('role','status');
    const help=node(document,'p','editor-history-help','되돌리기는 현재 열어 둔 곡의 수정에 적용돼요. 다른 곡을 열거나 분석 설정으로 악보를 다시 구성하면 기록이 초기화됩니다.');
    actions.append(undo,redo,review,count);host.append(actions,help);
    function render(state){
      undo.disabled=!state.canUndo;redo.disabled=!state.canRedo;review.disabled=state.busy||!state.reviewBars.length;
      count.textContent=state.reviewBars.length?state.reviewBars.length+'마디를 원곡과 비교해 보세요.':'자동 표시된 검토 마디 없음';
      undo.title=state.undoCount?'최근 '+state.undoCount+'회 수정 중 마지막 수정 되돌리기':'적용한 마디 수정이 없어요.';
      redo.title=state.redoCount?'되돌린 수정 다시 적용':'되돌린 수정이 없어요.';
    }
    const unsubscribe=controller.subscribe(event=>{if(event.type==='editor')render(event);});
    render(controller.getEditorState());
    return {render,dispose:unsubscribe};
  }
  function mount(){
    const controller=root.BassGenerator,document=root.document;
    if(!controller?.getLibraryState||!document)return null;
    return {collection:mountCollection(document.getElementById('collectionTools'),controller),editor:mountEditor(document.getElementById('editorTools'),controller)};
  }
  return {filterRows,mountCollection,mountEditor,mount};
});
