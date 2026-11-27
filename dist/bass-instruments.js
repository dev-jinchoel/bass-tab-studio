/* Standard bass instruments and suggested, editable playing guidance. No technique recognition. */
(function(root,factory){
  'use strict';
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.BassInstruments=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const PRESETS={4:[28,33,38,43],5:[23,28,33,38,43],6:[23,28,33,38,43,48]};
  const NAMES=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const LEVELS=['beginner','intermediate','advanced'];
  const LEFT={0:'개방현',1:'검지',2:'중지',3:'약지',4:'새끼손가락'};
  const RIGHT={i:'검지',m:'중지',T:'엄지 슬랩',P:'팝'};
  const TECHNIQUES={finger:'핑거스타일',slap:'엄지 슬랩',pop:'팝',ghost:'뮤트',slide:'슬라이드',hammer:'해머온',pull:'풀오프'};
  const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
  function instrument(count=4){
    count=Number(count);
    if(!PRESETS[count])throw new Error('현 개수는 4현, 5현 또는 6현을 선택해 주세요.');
    const tuning=PRESETS[count].slice(),stringNames=tuning.map(n=>NAMES[n%12]);
    return {stringCount:count,tuning,stringNames,tuningNames:tuning.map(n=>NAMES[n%12]+(Math.floor(n/12)-1)),minMidi:tuning[0],maxMidi:tuning.at(-1)+24,maxFrets:24,label:`${count}현 · ${stringNames.join('–')}`};
  }
  function candidates(midi,inst,{compact=false,fixed=null}={}){
    const result=[],span=compact?2:3;
    inst.tuning.forEach((open,string)=>{
      const fret=midi-open;
      if(!Number.isInteger(fret)||fret<0||fret>inst.maxFrets||fixed&&(fixed.string!==string||fixed.fret!==fret))return;
      if(fret===0){result.push({string,fret,leftFinger:0,handPosition:0});return;}
      for(let position=Math.max(1,fret-span);position<=Math.min(fret,inst.maxFrets-span);position++){
        const offset=fret-position;
        result.push({string,fret,handPosition:position,leftFinger:compact?[1,2,4][offset]:offset+1});
      }
    });
    return result;
  }
  function planPositions(entries,inst,level,compact,preserve){
    const weight=level==='beginner'?1.3:level==='intermediate'?.85:.55;
    const states=[];
    for(let i=0;i<entries.length;i++){
      const entry=entries[i],n=entry.note;
      const fixed=preserve&&Number.isInteger(n.string)&&n.string>=0&&n.string<inst.stringCount&&Number.isInteger(n.fret)&&n.fret>=0&&n.fret<=24&&inst.tuning[n.string]+n.fret===n.midi?{string:n.string,fret:n.fret}:null;
      let choices=candidates(n.midi,inst,{compact,fixed});
      if(preserve&&n.edited&&fixed&&Number.isInteger(n.leftFinger)&&n.leftFinger>=0&&n.leftFinger<=4){
        if((n.fret===0)!==(n.leftFinger===0))throw new Error('개방현은 왼손 0, 프렛을 누르는 음은 왼손 1–4로 표시해 주세요.');
        if(n.fret>0){
          const offset=compact&&n.leftFinger===4?2:n.leftFinger-1;
          const position=Math.max(1,n.fret-offset);
          choices=[{...fixed,leftFinger:n.leftFinger,handPosition:position}];
        }
      }
      if(!choices.length)throw new Error(`${inst.stringCount}현 0–24프렛 범위를 벗어나는 음이 있어요. 음높이를 확인해 주세요.`);
      const previous=states[i-1],previousEntry=entries[i-1];
      let tied=Boolean(previousEntry&&previousEntry.note.tieToNext&&n.tieFromPrevious&&previousEntry.note.midi===n.midi&&Math.abs(previousEntry.end-entry.start)<1e-7);
      if(tied&&!choices.some(c=>previous.some(p=>Number.isFinite(p.cost)&&p.string===c.string&&p.fret===c.fret&&p.handPosition===c.handPosition))){
        delete n.tieFromPrevious;delete previousEntry.note.tieToNext;tied=false;
      }
      const delta=previousEntry?Math.max(.06,entry.start-previousEntry.start):1;
      const speed=clamp(.4/delta,.2,3);
      for(const c of choices){
        const local=(c.fret===0?-.2:c.fret*.028)+Math.max(0,c.fret-7)*weight*.05+(c.leftFinger===4?.025:0);
        c.cost=Infinity;c.previous=-1;
        if(!previous){c.cost=local+c.handPosition*.018;continue;}
        for(let p=0;p<previous.length;p++){
          const before=previous[p];
          if(tied&&(before.string!==c.string||before.fret!==c.fret||before.handPosition!==c.handPosition))continue;
          const movement=c.handPosition&&before.handPosition?Math.abs(c.handPosition-before.handPosition):0;
          const skip=Math.abs(c.string-before.string);
          const moveCost=movement*weight*.38*speed+Math.max(0,movement-2)*weight*.23*speed;
          const stringCost=skip*weight*.18+Math.max(0,skip-1)*weight*.52*speed;
          const fingerCost=(!movement&&c.leftFinger===before.leftFinger&&c.fret!==before.fret&&c.fret&&before.fret)?.12*weight:0;
          const cost=before.cost+local+moveCost+stringCost+fingerCost;
          if(cost<c.cost){c.cost=cost;c.previous=p;}
        }
      }
      states.push(choices);
    }
    if(!states.length)return;
    let best=states.at(-1).reduce((index,c,i,a)=>c.cost<a[index].cost?i:index,0);
    for(let i=states.length-1;i>=0;i--){
      const c=states[i][best];
      Object.assign(entries[i].note,{string:c.string,fret:c.fret,leftFinger:c.leftFinger,handPosition:c.handPosition});
      best=c.previous;
    }
  }
  function annotateScore(score,options={}){
    if(!score||!Array.isArray(score.measures))throw new Error('운지를 표시할 악보가 없어요.');
    const inst=instrument(options.stringCount??score.stringCount??score.tuning?.length??4);
    const playStyle=(options.playStyle??score.playStyle)==='slap'?'slap':'fingerstyle';
    const handSpan=(options.handSpan??score.handSpan)==='standard'?'standard':'compact';
    const preserve=options.preserveFingering===true;
    Object.assign(score,{stringCount:inst.stringCount,tuning:inst.tuning.slice(),maxFrets:24,playStyle,handSpan});
    const beatsPerBar=(score.meter?.[0]||4)*4/(score.meter?.[1]||4),beatSec=60/(score.bpm||120);
    score.physicalGuidance={kind:'suggested_arrangement',description:'운지와 오른손 표시는 연습을 위한 제안이며, 음원에서 판별한 연주 기법이 아닙니다.',handSpan,playStyle,
      leftFingers:{...LEFT},rightHands:{...RIGHT},techniques:{...TECHNIQUES},
      positionMeaning:'포지션 숫자는 검지가 놓이는 기준 프렛입니다. 개방현에서는 이동을 준비할 수 있어요.',
      spanDescription:handSpan==='compact'?'좁은 손 간격: 기본적으로 1–2–4 운지, 세 프렛 범위 안에서 잡고 필요하면 이동합니다.':'일반 손 간격: 기본적으로 1–2–3–4 운지, 네 프렛 범위를 사용합니다.',
      caution:'손 크기와 악기 스케일에 맞춰 편한 운지로 바꿔 주세요. 큰 이동이 표시된 곳은 느린 속도로 나누어 연습하세요.'};
    for(const level of LEVELS){
      const entries=[];
      score.measures.forEach((bar,barIndex)=>(bar.notes?.[level]||[]).forEach(note=>{
        if(note.type==='rest'){for(const key of ['leftFinger','handPosition','rightHand','technique','shift','playabilityWarnings'])delete note[key];return;}
        const start=(barIndex*beatsPerBar+note.beat)*beatSec;
        entries.push({note,start,end:start+note.duration*beatSec,bar});
      }));
      planPositions(entries,inst,level,handSpan==='compact',preserve);
      let previous=null,lastFretted=null,alternate=0,shifts=0,maxHandShift=0,maxStringSkip=0,fastTransitions=0,attacks=0;
      const manualTechniques=new Set();
      for(const entry of entries){
        const n=entry.note,tied=Boolean(previous&&previous.note.tieToNext&&n.tieFromPrevious&&previous.note.midi===n.midi&&Math.abs(previous.end-entry.start)<1e-7);
        if(n.type==='ghost')n.technique='ghost';
        const manual=Boolean(n.edited&&Object.hasOwn(TECHNIQUES,n.technique));
        if(!tied)attacks++;
        if(manual)manualTechniques.add(n.technique);
        if(!manual){
          if(n.type==='ghost'){n.technique='ghost';n.rightHand=playStyle==='slap'?'T':alternate++%2?'m':'i';}
          else if(tied){n.technique=previous.note.technique;n.rightHand=previous.note.rightHand;}
          else if(playStyle==='slap'){
            const pop=level!=='beginner'&&n.string>=inst.stringCount-2&&previous&&n.midi-previous.note.midi>=5;
            n.technique=pop?'pop':'slap';n.rightHand=pop?'P':'T';
          }else{n.technique='finger';n.rightHand=alternate++%2?'m':'i';}
        }else if(['slide','hammer','pull'].includes(n.technique)){delete n.rightHand;}
        else if(n.technique==='slap')n.rightHand='T';
        else if(n.technique==='pop')n.rightHand='P';
        else if(n.technique==='finger'&&!['i','m'].includes(n.rightHand))n.rightHand=alternate++%2?'m':'i';
        else if(!['i','m','T','P'].includes(n.rightHand))n.rightHand=alternate++%2?'m':'i';
        n.techniqueSource=manual?'manual':'suggested';
        const warnings=[];
        if(preserve&&n.edited&&n.fret>0&&n.fret<(handSpan==='compact'&&n.leftFinger===4?3:n.leftFinger))warnings.push('직접 지정한 손가락 · 낮은 프렛에서 편한 손 위치인지 확인해 주세요.');
        const distance=n.fret&&lastFretted?Math.abs(n.handPosition-lastFretted.note.handPosition):0;
        n.shift=Boolean(n.fret&&lastFretted&&distance>0&&!tied);
        if(n.shift){shifts++;maxHandShift=Math.max(maxHandShift,distance);}
        if(previous&&!tied){
          const delta=entry.start-previous.start,skip=Math.abs(n.string-previous.note.string);
          maxStringSkip=Math.max(maxStringSkip,skip);
          if(n.shift&&distance>=3&&delta<.35){warnings.push('빠른 포지션 이동 · 속도를 낮춰 나누어 연습하세요.');fastTransitions++;}
          if(skip>=3&&delta<.4){warnings.push('큰 줄 이동 · 이동 중 나머지 줄을 뮤트하세요.');fastTransitions++;}
          if(['slide','hammer','pull'].includes(n.technique)&&n.string!==previous.note.string)warnings.push('이 연결 기법은 앞 음과 같은 줄인지 확인해 주세요.');
          if(n.technique==='hammer'&&n.fret<=previous.note.fret)warnings.push('해머온은 같은 줄의 높은 프렛으로 연결하는지 확인해 주세요.');
          if(n.technique==='pull'&&n.fret>=previous.note.fret)warnings.push('풀오프는 같은 줄의 낮은 프렛으로 연결하는지 확인해 주세요.');
        }else if(['slide','hammer','pull'].includes(n.technique))warnings.push('연결할 앞 음을 확인하고 시작음을 먼저 연주하세요.');
        if(level==='beginner'&&n.fret>12)warnings.push('높은 포지션 · 이 음은 원래 높이를 유지했어요. 천천히 위치를 확인하세요.');
        n.playabilityWarnings=warnings;
        if(n.fret)lastFretted=entry;
        previous=entry;
      }
      score.levels=score.levels||{};score.levels[level]=score.levels[level]||{};
      const meta=score.levels[level],frets=entries.map(e=>e.note.fret);
      meta.noteCount=entries.length;meta.fretRange=frets.length?[Math.min(...frets),Math.max(...frets)]:[0,0];
      const ratio=fastTransitions?.6:level==='beginner'?.75:level==='intermediate'?.85:1;
      meta.physicalMetrics={notes:entries.length,attacks,shifts,maxHandShift,maxStringSkip,fastTransitions,practiceBpm:Math.max(40,Math.round((score.bpm||120)*ratio))};
      meta.physicalTips=[playStyle==='slap'?(level==='beginner'?'초급의 자동 제안은 엄지 T 중심이며, 빠른 연결을 줄입니다. 직접 지정한 기법은 유지합니다.':'T는 엄지, P는 팝입니다. 표시는 선택한 연습 방식에 맞춘 제안입니다.'):'오른손 i·m은 검지·중지 교대 제안입니다. 같은 음의 붙임줄에서는 다시 뜯지 않아요.',
        handSpan==='compact'?'왼손은 1·2·4를 기본으로 쓰고, 큰 간격은 손을 벌리는 대신 포지션을 옮겨보세요.':'왼손은 1·2·3·4를 기본으로 표시합니다. 악기와 손에 맞게 바꿔 주세요.',
        `시작 연습 속도 제안: ${meta.physicalMetrics.practiceBpm} BPM. 원곡 속도와 연주 난이도를 확인하며 조절하세요.`];
      meta.goal=meta.physicalTips[0];
      if(manualTechniques.size)meta.physicalTips.push(`직접 지정한 기법: ${Array.from(manualTechniques).map(t=>TECHNIQUES[t]).join(' · ')}. 해당 음의 기호를 우선해 주세요.`);
      meta.facts=[`${inst.stringCount}현 표준 튜닝`,`${meta.fretRange.join('–')}프렛`,playStyle==='slap'?(level==='beginner'?'엄지 슬랩 중심':'슬랩·팝 제안'):(manualTechniques.size?'핑거 중심 · 수동 기법 포함':'핑거스타일'),`${entries.length}개 연주음`];
    }
    return score;
  }
  function fingerLabel(note){return note?.leftFinger===0?'개방현':LEFT[note?.leftFinger]?`왼손 ${note.leftFinger} · ${LEFT[note.leftFinger]}`:'운지 확인';}
  function techniqueLabel(note){return TECHNIQUES[note?.technique]||'핑거스타일';}
  return {instrument,annotateScore,candidates,fingerLabel,techniqueLabel,leftFingerNames:{...LEFT},rightHandNames:{...RIGHT},techniqueNames:{...TECHNIQUES},version:'1.0.0'};
});
