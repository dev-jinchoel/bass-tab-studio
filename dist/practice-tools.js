/* Short practice actions use the same transport as the full player controls. */
(() => {
  'use strict';
  const host=document.getElementById('practiceTools'),player=window.BassPractice;
  if(!host||!player?.setLoopRange||!player?.setTempo)return;
  const $=id=>document.getElementById(id);
  const setText=(id,value)=>{const el=$(id);if(el&&el.textContent!==value)el.textContent=value;};
  let focused=false,focusReturnTarget=null;
  host.classList.add('practice-tools');
  host.setAttribute('aria-label','빠른 연습 설정');
  host.innerHTML=`
    <div class="practice-tools-row">
      <div class="practice-tool-group">
        <div class="practice-tool-label"><span>짧게 반복</span><span id="practiceMeasureLabel"></span></div>
        <div class="practice-tool-buttons" role="group" aria-label="빠른 반복 구간">
          <button id="practiceLoopOneBtn" type="button">이 마디 반복</button>
          <button id="practiceLoopFourBtn" type="button" title="현재 마디부터 최대 네 마디를 반복해요">여기서 4마디</button>
          <button id="practiceLoopOffBtn" type="button" class="practice-tool-subtle" hidden>반복 끄기</button>
        </div>
      </div>
      <div class="practice-tool-group practice-speed-group">
        <div class="practice-tool-label"><span>느리게 익히기</span><span id="practiceTempoLabel"></span></div>
        <div class="practice-tool-buttons" role="group" aria-label="기준 템포에 대한 연습 속도">
          <button id="practiceSpeed60Btn" type="button" aria-pressed="false">60%</button>
          <button id="practiceSpeed80Btn" type="button" aria-pressed="false">80%</button>
          <button id="practiceSpeed100Btn" type="button" aria-pressed="false">100%</button>
        </div>
      </div>
      <button id="practiceFocusBtn" class="practice-focus-button" type="button" aria-pressed="false">집중 보기</button>
    </div>
    <div class="practice-tools-caption"><p id="practiceLoopSummary" role="status" aria-live="polite"></p><span>Space 재생·정지 · Esc 멈추기</span></div>
    <p id="practiceTempoHelp" class="practice-tempo-help" hidden></p>
    <div id="practiceFollowNotice" class="practice-follow-notice" hidden><p id="practiceFollowMessage" role="status" aria-live="polite"></p><button id="practiceFollowBtn" type="button">악보 따라가기 재개</button></div>`;

  // These two contextual controls remain reachable in the sticky transport
  // when a player has scrolled far below the shortcut row, including on mobile.
  const jumpNav=document.querySelector('.practice-jumps');
  function transportButton(id,label){
    if(!jumpNav)return null;
    const button=document.createElement('button');button.id=id;button.type='button';button.textContent=label;button.hidden=true;
    button.classList.add('practice-context-action');jumpNav.appendChild(button);return button;
  }
  const followTransport=transportButton('practiceFollowTransportBtn','따라가기 재개');
  const focusExit=transportButton('practiceExitFocusBtn','집중 보기 끝내기');

  function render(){
    const state=player.getState(),score=player.getScore();
    const current=state.currentBar||1,total=score.measures.length,busy=state.inputCaptureActive===true;
    const actualPercent=Math.round(state.tempo/score.bpm*100);
    setText('practiceMeasureLabel',`${current} / ${total}마디`);
    setText('practiceTempoLabel',`${actualPercent}% · ${Number(state.tempo.toFixed(1))} BPM`);
    setText('practiceLoopSummary',state.loop?`${state.loopStart}–${state.loopEnd}마디 반복${state.playing?' 중':' 준비 · 재생을 누르면 시작해요'}`:'마디를 선택한 뒤, 짧은 구간부터 이어서 연습해 보세요.');
    $('practiceLoopOffBtn').hidden=!state.loop;
    for(const id of ['practiceLoopOneBtn','practiceLoopFourBtn','practiceLoopOffBtn','practiceFocusBtn'])$(id).disabled=busy;
    for(const percent of [60,80,100]){
      const button=$(`practiceSpeed${percent}Btn`),requested=score.bpm*percent/100,available=requested>=40&&requested<=240;
      button.disabled=busy||!available;
      button.setAttribute('aria-pressed',String(Math.abs(state.tempo-requested)<.01));
      button.title=available?`기준 ${score.bpm} BPM의 ${percent}%`:'연습 템포는 40–240 BPM 범위에서 선택할 수 있어요';
    }
    const tempoHelp=state.source==='youtube'?'원곡 영상은 지원하는 재생 속도에 맞춰져요. 위에는 실제 적용된 속도가 표시됩니다.':score.bpm*.6<40?'이 곡의 연습 속도는 40 BPM 이상에서 선택할 수 있어요.':'';
    $('practiceTempoHelp').hidden=!tempoHelp;setText('practiceTempoHelp',tempoHelp);
    const followStopped=state.followPaused||!state.autoScroll;
    $('practiceFollowNotice').hidden=!followStopped;
    setText('practiceFollowMessage',state.followPaused?'악보를 직접 움직여서 자동 따라가기를 잠시 멈췄어요.':'악보 자동 따라가기가 꺼져 있어요.');
    $('practiceFollowBtn').disabled=busy;
    if(followTransport){followTransport.hidden=!followStopped;followTransport.disabled=busy;}
    if(focusExit)focusExit.hidden=!focused;
  }
  function setFocus(active,{scroll=false,restoreFocus=false}={}){
    const next=active===true;if(next===focused)return;
    if(next&&player.getState().inputCaptureActive)return;
    if(next)focusReturnTarget=document.activeElement;
    focused=next;document.body.classList.toggle('practice-focus',focused);
    $('practiceFocusBtn').setAttribute('aria-pressed',String(focused));
    $('practiceFocusBtn').textContent=focused?'집중 보기 끝내기':'집중 보기';
    if(focusExit)focusExit.hidden=!focused;
    if(scroll&&focused){
      const bar=player.getState().currentBar||1;
      document.querySelector(`.measure-card[data-bar="${bar}"]`)?.scrollIntoView({behavior:'smooth',block:'center'});
    }
    if(!focused&&restoreFocus)focusReturnTarget?.focus?.({preventScroll:true});
    if(typeof CustomEvent==='function')window.dispatchEvent?.(new CustomEvent('bass-practice-focus',{detail:{active:focused}}));
  }
  function repeat(count){
    const state=player.getState(),start=state.currentBar||1,total=player.getScore().measures.length;
    player.setLoopRange({startBar:start,endBar:Math.min(total,start+count-1),enabled:true,seekToStart:true});
    render();
  }
  function resumeFollowing(){player.resumeFollowing();$('currentBarBtn')?.focus?.({preventScroll:true});render();}
  $('practiceLoopOneBtn').addEventListener('click',()=>repeat(1));
  $('practiceLoopFourBtn').addEventListener('click',()=>repeat(4));
  $('practiceLoopOffBtn').addEventListener('click',()=>{
    const state=player.getState();player.setLoopRange({startBar:state.loopStart,endBar:state.loopEnd,enabled:false});render();
  });
  for(const percent of [60,80,100])$(`practiceSpeed${percent}Btn`).addEventListener('click',async()=>{
    await player.setTempo(player.getScore().bpm*percent/100);render();
  });
  $('practiceFocusBtn').addEventListener('click',()=>setFocus(!focused,{scroll:true}));
  $('practiceFollowBtn').addEventListener('click',resumeFollowing);
  followTransport?.addEventListener('click',resumeFollowing);
  focusExit?.addEventListener('click',()=>setFocus(false,{restoreFocus:true}));
  for(const id of ['settingsBtn','songSettingsBtn','fullScoreJumpBtn'])$(id)?.addEventListener('click',()=>setFocus(false),{capture:true});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.defaultPrevented&&focused)setFocus(false,{restoreFocus:true});});
  window.addEventListener('bass-practice-state',render);
  window.addEventListener('bass-score-loaded',()=>{setFocus(false);render();});
  window.addEventListener('bass-workspace-viewchange',event=>{if(event.detail?.view!=='practice')setFocus(false);});
  window.BassPracticeTools={setFocus,isFocused:()=>focused};
  render();
})();
