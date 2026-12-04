// The overview draws the selected arrangement, so rests, note density and timing
// agree with the score and the transport. No audio recording is needed to draw it.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const player = window.BassPractice;
  const track = $('mapTrack'), canvas = $('noteMap'), seek = $('mapSeek');
  if (!player || !canvas || !track || !seek) return;
  const ctx = canvas.getContext('2d');
  let pendingStart = null, lastScore, lastLevel, storageKey, saved = [];
  const levels = {beginner:'초급',intermediate:'중급',advanced:'상급'};
  const catalog = window.BassRepertoire || {};

  function keyFor(score) {
    // Include the time grid: a different excerpt or bar alignment is a different loop set.
    return 'bassroom.loops.1.' + JSON.stringify([score.videoId || score.title, score.kind,
      score.youtubeStart||0, score.firstDownbeat, score.bpm, score.meter, score.measures.length]);
  }
  function message(value) { $('mapFeedback').textContent = value; }
  function storeLoops(next) {
    try { localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch (_) { message('이 브라우저에 저장할 수 없어요.'); return false; }
    saved = next; renderLoops(); return true;
  }
  function renderLoops() {
    const list = $('myLoops'); list.replaceChildren();
    if (!saved.length) return;
    for (const loop of saved) {
      const chip = document.createElement('span');
      const open = document.createElement('button'), remove = document.createElement('button');
      open.type = remove.type = 'button';
      open.textContent = loop.a===loop.b?loop.a+'마디':loop.a+'–'+loop.b+'마디';
      open.title = '저장한 구간 반복';
      open.addEventListener('click', () => {
        pendingStart = null;
        player.setLoopRange({startBar:loop.a,endBar:loop.b,enabled:true,seekToStart:true});
        message(open.textContent+' 반복을 불러왔어요.');
      });
      remove.textContent='×'; remove.setAttribute('aria-label',open.textContent+' 저장 해제');
      remove.addEventListener('click', () => {
        if (storeLoops(saved.filter(item=>item!==loop))) message('저장한 구간을 지웠어요.');
      });
      chip.append(open, remove); list.append(chip);
    }
  }
  function draw(score, level) {
    if (!ctx) return;
    const w=track.clientWidth,h=track.clientHeight;
    if (!w || !h) return;
    const ratio=Math.min(window.devicePixelRatio||1,2);
    canvas.width=Math.round(w*ratio); canvas.height=Math.round(h*ratio);
    ctx.setTransform(ratio,0,0,ratio,0,0); ctx.clearRect(0,0,w,h);
    const n=score.measures.length, barWidth=w/n, barBeats=score.meter[0]*4/score.meter[1];
    let min=Infinity,max=-Infinity;
    for (const bar of score.measures) for (const note of bar.notes[level]) {
      if(note.type==='note'){min=Math.min(min,note.midi);max=Math.max(max,note.midi);}
    }
    const colors=['#a997f3','#b9a7ff','#7ed9c8','#edb090'];
    for(let i=0;i<score.sections.length;i++){
      const s=score.sections[i],x=(s.startBar-1)*barWidth;
      ctx.fillStyle=i%2?'#222431':'#1d202c';
      ctx.fillRect(x,0,(s.endBar-s.startBar+1)*barWidth,h);
      ctx.fillStyle='#3e4252';ctx.fillRect(x,0,1,h);
      ctx.fillStyle=colors[i%colors.length];
      for(let j=s.startBar-1;j<s.endBar;j++){
        for(const note of score.measures[j].notes[level]){
          if(note.type==='rest')continue;
          const y=h-7-(note.midi-min)/Math.max(8,max-min)*(h-14);
          ctx.fillRect((j+note.beat/barBeats)*barWidth,y,Math.max(1.4,note.duration/barBeats*barWidth-.5),2.5);
        }
      }
    }
  }
  // Reuse the actual engraved measures: the desk and full score share the same frets and rhythm.
  let deskState={}, deskFirst=1, reviewNotes=[], lastReview=-1;
  function renderDesk(score,state) {
    const first=Number($('firstNoteBtn').dataset.bar)||1;
    const cue=!state.playing && state.currentBar===1 && first>1 && !state.loop;
    const bar=cue?first:state.currentBar;
    const start=bar===score.measures.length?Math.max(1,bar-1):bar;
    if(deskState.score===score&&deskState.level===state.level&&deskState.start===start&&deskState.cue===cue&&deskState.fingers===state.showFingering&&deskState.playing===state.playing)return;
    deskState={score,level:state.level,start,cue,fingers:state.showFingering,playing:state.playing};
    deskFirst=start;
    const section=score.sections.find(s=>start>=s.startBar&&start<=s.endBar);
    $('deskSection').textContent=(section?.label||'')+'  /  '+levels[state.level];
    $('deskTitle').textContent=cue?'첫 연주 구간':'현재 연주 구간';
    $('deskStart').textContent=state.playing?'일시정지':'여기서 재생';
    const bars=$('deskBars');bars.replaceChildren();
    for(let i=start;i<=Math.min(start+1,score.measures.length);i++){
      const source=document.querySelector('.measure-card[data-bar="'+i+'"] svg');
      if(!source)continue;
      const button=document.createElement('button');button.type='button';
      const title=document.createElement('span');title.textContent=i+'마디';button.append(title);
      const svg=source.cloneNode(true);
      svg.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'));
      svg.querySelectorAll('.playhead').forEach(el=>el.remove());
      button.append(svg);button.setAttribute('aria-label',i+'마디 선택');
      button.addEventListener('click',()=>{player.seekBar(i);});
      bars.append(button);
    }
  }
  $('deskStart').addEventListener('click',()=>{
    if(!player.getState().playing)player.seekBar(deskFirst);
    $('playBtn').click();
  });
  function render() {
    const score=player.getScore(), state=player.getState(), n=score.measures.length;
    if (score!==lastScore || state.level!==lastLevel) {
      const key=keyFor(score);
      if(key!==storageKey){
        storageKey=key;pendingStart=null;message('');
        try { const rows=JSON.parse(localStorage.getItem(key)||'[]');
          saved=Array.isArray(rows)?rows.filter(r=>r && Number.isInteger(r.a)&&Number.isInteger(r.b)&&r.a>=1&&r.a<=r.b&&r.b<=n).slice(0,24):[];
        } catch(_){saved=[];}
        renderLoops();
      }
      if(lastScore!==score){
        const notes=score.measures.flatMap(m=>Object.values(m.notes).flat()).filter(n=>n.type!=='rest');
        const select=$('sessionStrings');select.value=score.tuning.length;
        for(const option of select.options){
          const inst=window.BassInstruments.instrument(Number(option.value));
          option.disabled=notes.some(n=>n.midi<inst.minMidi||n.midi>inst.maxMidi);
          option.textContent=option.value+'현'+(option.disabled?' (음역 밖)':'');
        }
      }
      reviewNotes=[];
      for(const m of score.measures)for(const n of m.notes[state.level])if(player.needsPitchReview(n))reviewNotes.push({bar:m.index,beat:n.beat,string:n.string,fret:n.fret});
      lastReview=-1;$('reviewPitch').hidden=!reviewNotes.length;
      $('reviewPitch').textContent='다시 들을 음 · '+reviewNotes.length;
      lastScore=score; lastLevel=state.level;
      draw(score,state.level);
      seek.max=n; $('mapEnd').textContent=n+'마디';
      const first=score.measures.find(bar=>bar.notes[state.level].some(note=>note.type!=='rest'));
      $('firstNoteBtn').disabled=!first; $('firstNoteBtn').dataset.bar=first?.index||'';
      $('mapReadout').textContent=levels[state.level]+' · '+n+'마디';
    }
    renderDesk(score,state);
    seek.value=state.currentBar;
    seek.setAttribute('aria-valuetext',state.currentBar+'마디');
    const fraction=Math.max(0,Math.min(1,(state.pos-score.firstDownbeat)/(n*score.meter[0]*4/score.meter[1]*60/score.bpm)));
    $('mapHead').style.left=(fraction*100)+'%';
    $('mapLoop').hidden=!state.loop;
    if(state.loop){
      $('mapLoop').style.left=((state.loopStart-1)/n*100)+'%';
      $('mapLoop').style.width=((state.loopEnd-state.loopStart+1)/n*100)+'%';
    }
    $('mapLoopOff').hidden=!state.loop&&pendingStart===null;
    $('setLoopA').setAttribute('aria-pressed',String(pendingStart!==null));
  }
  $('reviewPitch').addEventListener('click',()=>{
    if(!reviewNotes.length)return;
    const score=player.getScore(),state=player.getState();
    const barBeats=score.meter[0]*4/score.meter[1],position=(state.pos-score.firstDownbeat)*score.bpm/60;
    const startOf=entry=>(entry.bar-1)*barBeats+entry.beat;
    let idx=reviewNotes.findIndex((entry,i)=>startOf(entry)>=position-1e-6 && !(i===lastReview&&Math.abs(startOf(entry)-position)<1e-5));
    if(idx<0)idx=0;
    const note=reviewNotes[idx];lastReview=idx;
    player.pause();player.setLoopRange({startBar:note.bar,endBar:note.bar,enabled:true});
    player.seekNote(note.bar,note.beat);
    message(note.bar+'마디 · '+Number((1+note.beat*score.meter[1]/4).toFixed(2))+'박 · '+(score.tuning.length-note.string)+'번 줄 '+note.fret+'프렛. 재생하면 이 마디를 반복해요.');
  });
  $('sessionStrings').addEventListener('change',async event=>{
    const select=event.target;select.disabled=true;
    try{await window.BassGenerator.refinger(Number(select.value));}
    catch(error){message(error.message);}
    finally{select.value=player.getScore().tuning.length;select.disabled=false;}
  });
  $('sessionPlayMix').addEventListener('click',()=>{
    $('mixerDisclosure').open=true;
    $('songPlayBtn').click();
    $('mixerDisclosure').scrollIntoView({block:'center',behavior:'smooth'});
  });
  seek.addEventListener('input',()=>player.seekBar(Number(seek.value)));
  $('firstNoteBtn').addEventListener('click',()=>player.seekBar(Number($('firstNoteBtn').dataset.bar)));
  $('setLoopA').addEventListener('click',()=>{
    pendingStart=player.getState().currentBar;
    message('A는 '+pendingStart+'마디예요. 끝 마디를 고르고 B를 누르세요.'); render();
  });
  $('setLoopB').addEventListener('click',()=>{
    const state=player.getState(), a=pendingStart??(state.loop?state.loopStart:state.currentBar), b=state.currentBar;
    if(b<a){message('B는 '+a+'마디 이후로 선택해 주세요.');return;}
    pendingStart=null;player.setLoopRange({startBar:a,endBar:b,enabled:true,seekToStart:true});
    message(a+'–'+b+'마디 반복');render();
  });
  $('mapLoopOff').addEventListener('click',()=>{
    const state=player.getState();pendingStart=null;
    player.setLoopRange({startBar:state.loopStart,endBar:state.loopEnd,enabled:false});
    message('반복을 껐어요.');render();
  });
  $('markLoop').addEventListener('click',()=>{
    const state=player.getState();
    if(pendingStart!==null){message('B 끝을 지정한 뒤 저장하세요.');return;}
    const a=state.loop?state.loopStart:state.currentBar,b=state.loop?state.loopEnd:a;
    if(saved.some(r=>r.a===a&&r.b===b)){message('이미 저장한 구간이에요.');return;}
    if(saved.length>=24){message('곡당 24개까지 저장할 수 있어요.');return;}
    if(storeLoops([...saved,{a,b}]))message(a+'–'+b+'마디를 이 기기에 저장했어요.');
  });
  for(const button of document.querySelectorAll('[data-track]')){
    const key=button.dataset.track, item=catalog[key];
    if(!item)continue;
    button.textContent=item.file?'악보 열기':'채보 준비';
    $(key+'Status').textContent=item.label;
    button.addEventListener('click',()=>window.BassGenerator.openRelease(key));
  }
  let match=null;
  function matchLink(){
    let id='';
    try{id=window.BassGenerator.parseVideoId($('generatorYoutube').value);}catch(_){}
    match=Object.entries(catalog).find(([,item])=>item.videoId===id&&item.file);
    $('knownLink').hidden=!match;
    if(match)$('knownLinkText').textContent='곡집에 「'+match[1].title+'」 전체 악보가 있어요.';
  }
  $('generatorYoutube').addEventListener('input',matchLink);
  $('knownLinkOpen').addEventListener('click',()=>{if(match)window.BassGenerator.openRelease(match[0]);});
  window.addEventListener('bass-workspace-viewchange',matchLink);
  const redraw=()=>draw(player.getScore(),player.getState().level);
  if(window.ResizeObserver)new ResizeObserver(redraw).observe(track);
  else window.addEventListener('resize',redraw);
  window.addEventListener('bass-practice-state',render);
  window.addEventListener('bass-score-loaded',render);
  window.addEventListener('bass-workspace-viewchange',()=>requestAnimationFrame(redraw));
  render();
  // Each direct song link opens its matching published score on any device.
  const link=new URLSearchParams(location.search).get('song');
  const key=Object.hasOwn(catalog,link)?link:'iw';
  if((link||!location.hash)&&catalog[key]?.file)window.BassGenerator.openRelease(key,{initial:true});
})();
