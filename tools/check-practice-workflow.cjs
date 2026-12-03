// Exercise the real shortcut module and player with deterministic audio clocks.
// These checks cover transport behavior, not live media or transcription quality.
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const {harness}=require('./check-song-mix.cjs');
const moduleSource=fs.readFileSync(__dirname+'/../dist/practice-tools.js','utf8');
const mount=options=>{const h=harness(options);vm.runInContext(moduleSource,h.context);return h;};
const pageTarget={closest:()=>null};
const noteCardTarget={closest:selector=>selector.includes('[role="button"]')?{}:null};
const formTarget={closest:selector=>selector.includes('input')?{}:null};
const event=(overrides={})=>({target:pageTarget,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...overrides});
const checks=[];

(async()=>{
  const h=mount(),api=h.window.BassPractice;
  await h.bar(5);await h.el('practiceLoopOneBtn').click();
  assert.equal(h.state().loopStart,5);assert.equal(h.state().loopEnd,5);assert(h.state().loop);assert(!h.state().playing);
  assert(Math.abs(h.state().pos-h.start(5))<1e-9);assert.equal(h.el('loopStart').value,5);assert.equal(h.el('loopEnd').value,5);
  await h.bar(65);await h.el('practiceLoopFourBtn').click();
  assert.equal(h.state().loopStart,65);assert.equal(h.state().loopEnd,66);assert(h.el('practiceLoopSummary').textContent.includes('65–66마디'));
  await h.el('practiceLoopOffBtn').click();assert(!h.state().loop);assert(Math.abs(h.state().pos-h.start(65))<1e-9);
  checks.push('Quick loops use the selected bar, preserve paused state, clamp to the song end, and keep the full loop controls in sync.');

  for(const range of [{startBar:0,endBar:4},{startBar:5,endBar:4},{startBar:1,endBar:67},{startBar:1.5,endBar:2},{startBar:'1',endBar:2},{startBar:1,endBar:2,enabled:'true'}])assert.throws(()=>api.setLoopRange(range));
  h.setInputCaptureActive(true);const before=h.state().loopStart;
  assert.equal(api.setLoopRange({startBar:1,endBar:4}),false);assert.equal(h.state().loopStart,before);
  assert(h.el('practiceLoopOneBtn').disabled&&h.el('practiceSpeed80Btn').disabled&&h.el('practiceFocusBtn').disabled);
  h.setInputCaptureActive(false);assert(!h.el('practiceLoopOneBtn').disabled);
  checks.push('Invalid loop bounds are rejected and capture cannot be interrupted by shortcut playback controls.');

  await h.bar(5);await h.el('countInToggle').emit('change',{target:{checked:false}});await h.el('practiceLoopOneBtn').click();await h.el('playBtn').click();await h.advance(11);
  assert(h.state().playing);assert(h.state().pos>=h.start(5)&&h.state().pos<h.start(6));
  await h.el('practiceLoopFourBtn').click();await h.advance(2);assert(h.state().playing);assert.equal(h.state().loopEnd,8);
  const position=h.state().pos;await h.el('practiceLoopOffBtn').click();assert(h.state().playing);assert(Math.abs(h.state().pos-position)<.05);
  api.pause();
  checks.push('Changing or disabling a quick loop while playing keeps the transport alive and applies the new bounds without a jump on disable.');

  for(const percent of [60,80,100]){
    await h.el(`practiceSpeed${percent}Btn`).click();
    assert(Math.abs(h.state().tempo-92*percent/100)<1e-9);
    assert.equal(h.el(`practiceSpeed${percent}Btn`).attrs['aria-pressed'],'true');
    assert(h.el('practiceTempoLabel').textContent.startsWith(`${percent}%`));
  }
  await h.el('songPlayBtn').click();await h.advance(.1);await h.el('practiceSpeed60Btn').click();await h.flush();
  assert.equal(h.yt.rate,.5);assert.equal(h.state().tempo,46);assert(h.el('practiceTempoLabel').textContent.startsWith('50%'));
  for(const percent of [60,80,100])assert.equal(h.el(`practiceSpeed${percent}Btn`).attrs['aria-pressed'],'false');
  api.pause();
  checks.push('Tempo presets use the score BPM; YouTube rounding is reflected as the actual supported rate instead of claiming the requested percentage.');

  const scroll=mount({cardRect:{top:80,bottom:280,left:20,right:600},toolbarRect:{top:16,bottom:300,left:0,right:1000}});
  await scroll.bar(5);await scroll.el('countInToggle').emit('change',{target:{checked:false}});await scroll.el('playBtn').click();await scroll.advance(.1);
  assert(scroll.scrolls.length>0);assert(!scroll.state().followPaused);
  await scroll.documentEvent('scroll',event());assert(!scroll.state().followPaused,'Programmatic scroll must not stop following');
  await scroll.documentEvent('wheel',event({target:noteCardTarget,deltaY:120}));assert(scroll.state().followPaused&&scroll.state().playing);
  const stoppedAt=scroll.scrolls.length;await scroll.advance(4);assert.equal(scroll.scrolls.length,stoppedAt);
  assert(!scroll.el('practiceFollowTransportBtn').hidden);assert(!scroll.el('practiceFollowNotice').hidden);
  await scroll.el('practiceFollowTransportBtn').click();assert(!scroll.state().followPaused&&scroll.state().autoScroll);assert(scroll.scrolls.length>stoppedAt);assert(scroll.el('practiceFollowTransportBtn').hidden);
  checks.push('Manual scrolling on a note card pauses only following, not audio; automatic scroll events do not pause it, and the sticky resume action returns to the active bar.');

  await scroll.documentEvent('wheel',event({target:formTarget,deltaY:120}));assert(!scroll.state().followPaused);
  await scroll.documentEvent('wheel',event({deltaY:120,ctrlKey:true}));assert(!scroll.state().followPaused);
  await scroll.documentEvent('keydown',event({key:'PageDown',target:noteCardTarget}));assert(scroll.state().followPaused);
  scroll.window.BassPractice.resumeFollowing();
  await scroll.documentEvent('touchstart',event({touches:[{clientX:100,clientY:100}]}));
  await scroll.documentEvent('touchmove',event({touches:[{clientX:101,clientY:103}]}));assert(!scroll.state().followPaused);
  await scroll.documentEvent('touchmove',event({touches:[{clientX:100,clientY:140}]}));assert(scroll.state().followPaused);
  await scroll.documentEvent('touchend',event());scroll.window.BassPractice.resumeFollowing();
  await scroll.documentEvent('touchstart',event({target:formTarget,touches:[{clientX:100,clientY:100}]}));
  await scroll.documentEvent('touchmove',event({target:formTarget,touches:[{clientX:100,clientY:150}]}));assert(!scroll.state().followPaused);
  checks.push('Wheel and touch adjustments in form controls do not suspend following; page keys and an intentional touch scroll do.');

  await scroll.el('autoScrollToggle').emit('change',{target:{checked:false}});assert(!scroll.state().autoScroll);assert(!scroll.el('practiceFollowTransportBtn').hidden);
  await scroll.el('practiceFollowBtn').click();assert(scroll.state().autoScroll&&scroll.el('autoScrollToggle').checked);
  scroll.window.BassPractice.pause();
  const keyPlay=event({code:'Space',key:' ',target:formTarget});await scroll.documentEvent('keydown',keyPlay);await scroll.flush();assert(!scroll.state().playing&&!keyPlay.defaultPrevented);
  await scroll.documentEvent('keydown',event({code:'Space',target:{isContentEditable:true,closest:()=>null}}));await scroll.flush();assert(!scroll.state().playing);
  await scroll.documentEvent('keydown',event({code:'Space',repeat:true}));await scroll.flush();assert(!scroll.state().playing);
  await scroll.documentEvent('keydown',event({code:'Space',ctrlKey:true}));await scroll.flush();assert(!scroll.state().playing);
  const plainSpace=event({code:'Space'});await scroll.documentEvent('keydown',plainSpace);await scroll.flush();assert(scroll.state().playing&&plainSpace.defaultPrevented);
  await scroll.documentEvent('keydown',event({code:'Space'}));await scroll.flush();assert(!scroll.state().playing);
  checks.push('Following can be explicitly re-enabled; Space ignores form/contenteditable input, key repeats and modifier shortcuts while still toggling normal playback.');

  const focus=h.window.BassPracticeTools;
  h.el('practiceFocusBtn').focus();await h.el('practiceFocusBtn').click();
  assert(focus.isFocused()&&h.document.body.classList.contains('practice-focus'));assert(!h.el('practiceExitFocusBtn').hidden);
  await h.documentEvent('keydown',event({key:'Escape'}));assert(!focus.isFocused()&&h.el('practiceExitFocusBtn').hidden);assert.equal(h.document.activeElement,h.el('practiceFocusBtn'));
  await h.el('practiceFocusBtn').click();await h.el('practiceExitFocusBtn').click();assert(!focus.isFocused());
  await h.el('practiceFocusBtn').click();await h.el('settingsBtn').click();assert(!focus.isFocused());
  await h.el('practiceFocusBtn').click();await h.windowEvent('bass-workspace-viewchange',{detail:{view:'library'}});assert(!focus.isFocused());
  checks.push('Focus view has a persistent mobile exit, Escape restores the invoking control, and settings or workspace changes leave focus mode.');

  const view=mount(),viewPlayer=view.window.BassPractice,scrollTargets=[];
  const originalQuery=view.document.querySelector;
  view.window.BassFullScore={};
  view.document.querySelector=selector=>{
    if(/data-full-bar="\d+"/.test(selector))return{classList:{add(){},remove(){}},getBoundingClientRect:()=>({top:1000,bottom:1200,left:20,right:600}),scrollIntoView:()=>scrollTargets.push('full')};
    const target=originalQuery(selector);
    if(target&&/\.measure-card\[data-bar="\d+"\]$/.test(selector))return{...target,classList:target.classList,getBoundingClientRect:()=>({top:1000,bottom:1200,left:20,right:600}),scrollIntoView:()=>scrollTargets.push('cards')};
    return target;
  };
  view.el('fullScoreSection').getBoundingClientRect=()=>({top:2000,bottom:2600});
  view.document.body.dataset.scoreView='full';viewPlayer.resumeFollowing();
  assert.equal(view.state().view,'full');assert.equal(scrollTargets.at(-1),'full','An explicit sheet view must never follow hidden cards');
  await view.el('playBtn').click();await view.advance(.1);assert.equal(view.state().view,'full','Starting playback must retain the selected sheet view');viewPlayer.pause();
  view.el('fullScoreSection').getBoundingClientRect=()=>({top:200,bottom:420});
  view.document.body.dataset.scoreView='cards';viewPlayer.resumeFollowing();
  assert.equal(view.state().view,'cards');assert.equal(scrollTargets.at(-1),'cards','An explicit card view must override incidental sheet geometry');
  delete view.document.body.dataset.scoreView;viewPlayer.resumeFollowing();assert.equal(view.state().view,'full');assert.equal(scrollTargets.at(-1),'full');
  view.el('fullScoreSection').getBoundingClientRect=()=>({top:2000,bottom:2600});viewPlayer.resumeFollowing();assert.equal(view.state().view,'cards');
  checks.push('Explicit card/sheet selection controls playback and following regardless of hidden-panel geometry; legacy pages still use the viewport fallback.');

  const printCalls=[];view.window.print=()=>printCalls.push({view:view.document.body.dataset.printView,playing:view.state().playing});
  await view.el('playBtn').click();await view.flush();assert(view.state().playing);
  await view.el('printBtn').click();assert.equal(printCalls.at(-1).view,'full');assert.equal(printCalls.at(-1).playing,false);
  await view.windowEvent('afterprint',{});assert.equal(view.document.body.dataset.printView,undefined);
  await view.el('fullScorePrintBtn').click();assert.equal(printCalls.at(-1).view,'full');assert.equal(printCalls.length,2);
  checks.push('Both PDF/print actions pause playback and print the full score, matching the toolbar label; afterprint clears the temporary print state.');

  const custom=JSON.parse(JSON.stringify(api.getScore()));
  custom.title='6현 6/8 연습';custom.bpm=60;custom.meter=[6,8];custom.firstDownbeat=.5;custom.tuning=[23,28,33,38,43,48];custom.videoId='';custom.duration=6.5;
  custom.sections=[{id:'practice',label:'전체',startBar:1,endBar:2,tip:''}];
  custom.measures=custom.measures.slice(0,2).map((m,i)=>({...m,index:i+1,chords:[{beat:0,duration:3,symbol:'C'}],notes:Object.fromEntries(['beginner','intermediate','advanced'].map(k=>[k,[{type:'rest',beat:0,duration:3}]]))}));
  await api.loadScore(custom);assert.equal(h.el('practiceMeasureLabel').textContent,'1 / 2마디');assert(h.el('practiceSpeed60Btn').disabled,'A 36 BPM preset must not pretend it is available below the transport minimum');
  await h.bar(2);await h.el('practiceLoopFourBtn').click();assert.equal(h.state().loopStart,2);assert.equal(h.state().loopEnd,2);assert.equal(h.state().pos,3.5);
  assert.equal(api.getScore().tuning.length,6);assert(!h.state().followPaused);
  checks.push('Loaded 6-string 6/8 scores update shortcut bounds and timing; unsupported low BPM presets are disabled honestly.');

  console.log(JSON.stringify({passed:checks.length,environment:'Actual app and shortcut scripts in a deterministic Node media/DOM harness; no live browser/audio claim.',checks},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
