// Exercise the actual player and workspace together. The Node harness models
// media clocks and DOM events; print CSS is checked as a contract, not a PDF.
'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {harness}=require('./check-song-mix.cjs');
const dist=__dirname+'/../dist/';
const workspaceSource=fs.readFileSync(dist+'workspace-ui.js','utf8');
const fullScoreSource=fs.readFileSync(dist+'full-score.js','utf8');
const html=fs.readFileSync(dist+'index.html','utf8');
const workspaceCss=fs.readFileSync(dist+'workspace-ui.css','utf8');
const panes={practice:'practiceView',create:'songBuilder',library:'savedTabs'};
const tabs={practice:'studioTabPractice',create:'studioTabCreate',library:'studioTabLibrary'};
const checks=[],failures=[];
async function check(name,run){try{await run();checks.push(name);}catch(error){failures.push({name,error:error.stack||String(error)});}}

async function mount({hash=''}={}){
  const h=harness(),listeners=new Set(),prints=[];
  let activity={active:false,message:'',progress:null};
  // The shared transport harness supports object capture options. Workspace
  // also uses the browser's boolean shorthand; normalize it without changing
  // the real modules so capture-before-bubble ordering is actually exercised.
  const prototype=Object.getPrototypeOf(h.el('studioTabs')),listen=prototype.addEventListener;
  prototype.addEventListener=function(type,callback,options){return listen.call(this,type,callback,options===true?{capture:true}:options);};
  prototype.dispatchEvent=function(event){this.emit(event.type,{...event,target:this});return !event.defaultPrevented;};
  h.context.Event=class Event{
    constructor(type,options={}){this.type=type;this.bubbles=options.bubbles===true;this.defaultPrevented=false;}
    preventDefault(){this.defaultPrevented=true;}
  };
  h.window.BassGenerator={
    getActivityState:()=>({...activity}),
    subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener);}
  };
  h.publish=(type,detail={})=>{
    if(type==='activity')activity={...activity,...detail};
    for(const listener of listeners)listener({type,...detail});
  };
  h.window.print=()=>{
    h.windowEvent('beforeprint',{});
    prints.push({view:h.document.body.dataset.workspaceView,printView:h.document.body.dataset.printView,practiceHidden:h.el('practiceView').hidden});
  };
  h.prints=prints;
  h.context.location.hash=hash;
  h.el('noteEditor').hidden=true;
  h.el('mixerDisclosure').open=false;
  vm.runInContext(fullScoreSource,h.context);
  await h.window.BassPractice.loadScore(JSON.parse(JSON.stringify(h.window.BassPractice.getScore())));
  vm.runInContext(workspaceSource,h.context);
  return h;
}

function assertPane(h,selected){
  assert.equal(h.window.BassWorkspace.getState().view,selected);
  assert.equal(h.document.body.dataset.workspaceView,selected);
  for(const [view,id] of Object.entries(panes)){
    assert.equal(h.el(id).hidden,view!==selected,id+' visibility');
    assert.equal(h.el(tabs[view]).attrs['aria-selected'],String(view===selected));
    assert.equal(h.el(tabs[view]).tabIndex,view===selected?0:-1);
  }
  assert.equal(h.el('sectionSidebar').hidden,selected!=='practice');
}
function scoreView(h){return h.document.body.dataset.scoreView;}
function key(key){const event={key,defaultPrevented:false,preventDefault(){event.defaultPrevented=true;}};return event;}
function scrollObservation(h,id){
  const observations=[];
  h.el(id).scrollIntoView=()=>observations.push({view:scoreView(h),mixerOpen:h.el('mixerDisclosure').open});
  return observations;
}
function printBlocks(css){
  const blocks=[],pattern=/@media\s+print\s*\{/g;let match;
  while((match=pattern.exec(css))){
    let cursor=pattern.lastIndex,depth=1;
    for(;cursor<css.length&&depth;cursor++){if(css[cursor]==='{')depth++;else if(css[cursor]==='}')depth--;}
    assert.equal(depth,0,'Print media block must be balanced');
    blocks.push(css.slice(pattern.lastIndex,cursor-1));pattern.lastIndex=cursor;
  }
  return blocks.join('\n');
}

(async()=>{
  await check('Only the selected practice/create/library panel is exposed, with matching tab and sidebar state',async()=>{
    for(const id of [...Object.values(panes),...Object.values(tabs),'studioTabs','noteEditor','editorBar','mixerDisclosure'])assert(html.includes('id="'+id+'"'),'Missing actual HTML host '+id);
    const h=await mount();assertPane(h,'practice');
    for(const view of ['create','library','practice']){await h.el(tabs[view]).click();assertPane(h,view);}
    assert.equal(h.window.BassWorkspace.setView('missing'),false);assertPane(h,'practice');
  });

  await check('Workspace keyboard selection wraps and leaves one reachable selected tab',async()=>{
    const h=await mount();
    for(const [pressed,expected] of [['ArrowRight','create'],['ArrowRight','library'],['ArrowRight','practice'],['ArrowLeft','library'],['Home','practice'],['End','library']]){
      const event=key(pressed);await h.el('studioTabs').emit('keydown',event);
      assert(event.defaultPrevented);assertPane(h,expected);assert.equal(h.document.activeElement,h.el(tabs[expected]));
    }
    const untouched=key('PageDown');await h.el('studioTabs').emit('keydown',untouched);assert(!untouched.defaultPrevented);assertPane(h,'library');
  });

  await check('Full-score settings and section navigation reveal cards before existing scroll handlers run',async()=>{
    const h=await mount(),settings=scrollObservation(h,'practiceSettings');
    await h.el('fullScoreJumpBtn').click();assert.equal(scoreView(h),'full');
    await h.el('settingsBtn').click();assert.equal(scoreView(h),'cards');assert.equal(settings.length,1);assert.equal(settings[0].view,'cards');
    const section=h.window.BassPractice.getScore().sections[1],sectionScroll=scrollObservation(h,'section-'+section.id);
    await h.el('fullScoreJumpBtn').click();
    const target={closest:selector=>selector==='[data-section]'?{dataset:{section:section.id}}:null};
    await h.el('sectionList').emit('click',{target});
    assert.equal(scoreView(h),'cards');assert.equal(sectionScroll.length,1);assert.equal(sectionScroll[0].view,'cards');assert.equal(h.state().currentBar,section.startBar);
    await h.el('fullScoreJumpBtn').click();
    await h.el('levelTabs').emit('click',{target:{closest:selector=>selector==='[data-level]'?{dataset:{level:'intermediate'}}:null}});
    assert.equal(scoreView(h),'cards');assert.equal(h.state().level,'intermediate');assert.equal(h.state().currentBar,section.startBar);
  });

  await check('Selected full-score mode survives playback and following even when its notation starts below the viewport midpoint',async()=>{
    const h=await mount();h.el('fullScoreSection').getBoundingClientRect=()=>({top:600,bottom:1800,left:20,right:1000});
    await h.el('fullScoreJumpBtn').click();assert.equal(scoreView(h),'full');
    await h.el('playBtn').click();assert.equal(h.state().view,'full');h.window.BassPractice.pause();
    await h.el('nextBtn').click();assert.equal(h.state().view,'full');
    h.window.BassPractice.resumeFollowing();assert.equal(h.state().view,'full');
    await h.el('cardScoreViewBtn').click();assert.equal(scoreView(h),'cards');
    await h.el('playBtn').click();assert.equal(h.state().view,'cards');h.window.BassPractice.pause();
  });

  await check('A score refresh preserves the current workspace; explicit new-score completion opens practice without resetting playback settings',async()=>{
    const h=await mount(),player=h.window.BassPractice;
    const playback={source:'synth',level:'advanced',tempo:80,offsets:{youtube:1.25,local:-.35}};
    await h.el('studioTabLibrary').click();
    const edited=JSON.parse(JSON.stringify(player.getScore()));edited.title='수정 중인 악보';
    await player.loadScore(edited,{keepAudio:true,playback});
    assertPane(h,'library');assert.equal(h.el('currentScoreLabel').textContent,'수정 중인 악보');
    h.publish('editor');assertPane(h,'library');
    await h.el('studioTabCreate').click();
    await h.windowEvent('bass-score-loaded',{detail:{title:edited.title,measures:edited.measures.length}});assertPane(h,'create');
    await h.windowEvent('bass-open-workspace',{detail:{view:'practice'}});assertPane(h,'practice');
    assert.equal(h.document.activeElement,h.el('practiceView'));
    assert.deepEqual(JSON.parse(JSON.stringify(player.getPlaybackSettings())),playback);
  });

  await check('Editing becomes available after generation, obeys busy state, and opens the currently played level and measure',async()=>{
    const h=await mount(),focusCalls=[];assert(h.el('editCurrentScoreBtn').disabled);
    h.el('noteEditor').hidden=false;h.publish('editor');assert(!h.el('editCurrentScoreBtn').disabled);
    h.publish('activity',{active:true,message:'검사 중'});assert(h.el('editCurrentScoreBtn').disabled);assert(!h.el('workspaceActivity').hidden);
    h.publish('activity',{active:false});assert(!h.el('editCurrentScoreBtn').disabled);assert(h.el('workspaceActivity').hidden);
    h.window.BassPracticeTools={setFocus(value){focusCalls.push(value);}};
    await h.bar(6);await h.el('levelTabs').emit('click',{target:{closest:selector=>selector==='[data-level]'?{dataset:{level:'advanced'}}:null}});
    let rendered=0;h.el('editorBar').addEventListener('change',()=>rendered++);
    await h.el('fullScoreJumpBtn').click();await h.el('editCurrentScoreBtn').click();
    assertPane(h,'practice');assert.equal(scoreView(h),'cards');assert.equal(h.el('editorLevel').value,'advanced');assert.equal(h.el('editorBar').value,'6');
    assert.equal(rendered,1);assert.equal(h.el('noteEditor').open,true);assert.equal(h.document.activeElement,h.el('editorLevel'));assert.deepEqual(focusCalls,[false]);
  });

  await check('The mixer opens before its transport shortcut scrolls to it',async()=>{
    const h=await mount(),observed=scrollObservation(h,'songMixer');
    await h.el('songSettingsBtn').click();assert.equal(observed.length,1);assert.equal(observed[0].mixerOpen,true);
  });

  await check('Deep links reveal their matching pane and card targets are not left hidden behind full-score mode',async()=>{
    const h=await mount({hash:'#savedTabs'});assertPane(h,'library');
    for(const hash of ['#score','#practiceSettings','#noteEditor']){
      h.el('noteEditor').hidden=false;h.window.BassWorkspace.setScoreView('full');
      h.context.location.hash=hash;await h.windowEvent('hashchange',{});
      assertPane(h,'practice');assert.equal(scoreView(h),'cards');
    }
    h.context.location.hash='#songMixer';await h.windowEvent('hashchange',{});assert.equal(h.el('mixerDisclosure').open,true);
    h.context.location.hash='#songBuilder';await h.windowEvent('hashchange',{});assertPane(h,'create');
  });

  await check('Full printing from create/library retains the workspace and the print stylesheet exposes its hidden practice ancestor',async()=>{
    const h=await mount();
    for(const view of ['create','library']){
      await h.el(tabs[view]).click();assert(h.el('practiceView').hidden);
      await h.el('printBtn').click();assert.equal(h.prints.at(-1).printView,'full');assert.equal(h.prints.at(-1).view,view);
      assert.equal(h.document.body.dataset.workspacePrint,'true');
      await h.windowEvent('afterprint',{});assert.equal(h.document.body.dataset.printView,undefined);assert.equal(h.document.body.dataset.workspacePrint,undefined);assertPane(h,view);
    }
    const printCss=printBlocks(workspaceCss),rules=[...printCss.matchAll(/([^{}]+)\{([^{}]+)\}/g)].map(match=>({selectors:match[1].split(',').map(value=>value.trim()),declarations:match[2]}));
    const forceVisible=selector=>rules.some(rule=>rule.selectors.includes(selector)&&/display\s*:\s*block\s*!important/.test(rule.declarations));
    assert(forceVisible('#practiceView[hidden]'),'Hidden practice panel must be printable from create/library');
    assert(forceVisible('body[data-print-view=full] #fullScoreSection'),'Full sheets must override the screen-only hidden view');
    assert(html.indexOf('workspace-ui.css')>html.indexOf('styles.css'),'Print corrections must follow the base stylesheet');
  });

  console.log(JSON.stringify({passed:checks.length,failed:failures.length,environment:'Actual app, full-score and workspace scripts in the existing deterministic Node DOM/media harness. CSS visibility is a static print contract; no live browser or PDF claim.',checks,failures},null,2));
  if(failures.length)process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=1;});
