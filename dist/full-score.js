/* Continuous, printable TAB engraving of the existing practice-note data. */
(() => {
  'use strict';

  const PAGE_WIDTH = 1000;
  const PAGE_HEIGHT = 1414;
  const STAFF_LEFT = 66;
  const BAR_LEFT = 110;
  const STAFF_RIGHT = 944;
  const SYSTEM_TOP = 294;
  const STRING_GAP = 15;
  const LEVEL_NAMES = {beginner:'초급',intermediate:'중급',advanced:'상급'};
  const pitchNames=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const namesFor=S=>(S.tuning||[28,33,38,43]).map(m=>pitchNames[m%12]);
  const techniqueSymbols={finger:'',slap:'T',pop:'P',ghost:'×',slide:'sl.',hammer:'h',pull:'p'};
  const esc = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const num = value => Number(value.toFixed(3));
  const text = (x,y,value,extra='') => `<text x="${num(x)}" y="${num(y)}" ${extra}>${esc(value)}</text>`;
  const line = (x1,y1,x2,y2,extra='') => `<line x1="${num(x1)}" y1="${num(y1)}" x2="${num(x2)}" y2="${num(y2)}" ${extra}/>`;
  const isDotted = d => [0.375,0.75,1.5,3].some(v=>Math.abs(v-d)<0.001);
  const baseDuration = d => Math.abs(d-1/3)<1e-6?.5:Math.abs(d-2/3)<1e-6?1:isDotted(d)?d/1.5:d;
  const flagsFor = d => baseDuration(d)<=0.25?2:baseDuration(d)<1?1:0;
  const glyphWidth = n => n.type==='rest'?16:n.type==='ghost'?17:String(n.fret).length*11.5+4;
  const textUnits=value=>Array.from(String(value||'')).reduce((sum,c)=>sum+(c.charCodeAt(0)>255?2:1),0);
  function fitText(value,limit) {
    const string=String(value||'');if(textUnits(string)<=limit)return string;
    let out='',units=0;for(const c of Array.from(string)){const next=c.charCodeAt(0)>255?2:1;if(units+next>limit-2)break;out+=c;units+=next;}
    return out+'…';
  }
  function titleLines(value) {
    const string=String(value||'');if(textUnits(string)<=49)return [string];
    let first='',rest=string,units=0;
    for(const c of Array.from(string)){const next=c.charCodeAt(0)>255?2:1;if(units+next>56)break;first+=c;units+=next;rest=rest.slice(c.length);}
    return [first,fitText(rest,56)].filter(Boolean);
  }

  // Optical spacing keeps adjacent two-digit frets separate while retaining
  // extra room after longer values. Chord positions interpolate this rhythm map.
  function measureLayout(notes,x,width,barBeats=4) {
    const left=x+22,right=x+width-18;
    if(notes.length===1) return {xs:[x+width/2],atBeat:b=>left+(right-left)*b/barBeats};
    const minimum=[],weights=[];
    for(let i=0;i<notes.length;i++) {
      minimum.push(i===notes.length-1?13:(glyphWidth(notes[i])+glyphWidth(notes[i+1]))/2+8);
      weights.push(Math.sqrt(notes[i].duration));
    }
    const totalMin=minimum.reduce((a,b)=>a+b,0),totalWeight=weights.reduce((a,b)=>a+b,0);
    const extra=Math.max(0,right-left-totalMin),compression=Math.min(1,(right-left)/totalMin);
    const xs=[];let cursor=left;
    notes.forEach((n,i)=>{xs.push(cursor);cursor+=minimum[i]*compression+extra*weights[i]/totalWeight;});
    return {xs,atBeat:b=>{
      if(b<=notes[0].beat)return xs[0];
      let i=notes.length-1;
      for(let j=0;j<notes.length-1;j++)if(b<notes[j+1].beat){i=j;break;}
      const end=i+1<notes.length?xs[i+1]:right;
      return xs[i]+(end-xs[i])*Math.min(1,(b-notes[i].beat)/notes[i].duration);
    }};
  }

  function dot(x,y) { return `<circle cx="${num(x)}" cy="${num(y)}" r="1.8" fill="#111"/>`; }

  function restMark(n,x,y) {
    const base=baseDuration(n.duration);let body='';
    if(base>=2) {
      // Whole rest hangs from a line; half rest sits on a line.
      const restY=base>=4?y+15:y+25;
      body=`<rect x="${num(x-6.5)}" y="${restY}" width="13" height="5" fill="#111"/>`;
    } else if(base>=1) {
      body=`<path d="M-4 -13 L5 -4 L0 3 L5 10 Q-4 6 -3 17 Q-12 11 -5 3 L-9 -5 Z" transform="translate(${num(x)} ${y+22})" fill="#111"/>`;
    } else {
      const count=base<=0.25?2:1,top=y+10;
      body=line(x+5,top-1,x-3,top+24+(count-1)*7,'stroke="#111" stroke-width="1.9"');
      for(let i=0;i<count;i++) {
        const flagY=top+3+i*8;
        body+=`<ellipse cx="${num(x-2)}" cy="${flagY}" rx="3.4" ry="2.8" fill="#111"/>`;
        body+=`<path d="M${num(x-1)} ${flagY+2} Q${num(x+3)} ${flagY+5} ${num(x+5-i*2)} ${flagY-2}" fill="none" stroke="#111" stroke-width="1.6"/>`;
      }
    }
    if(isDotted(n.duration))body+=dot(x+12,y+22);
    return body;
  }

  function singleFlag(x,y,number) {
    let out='';
    for(let f=0;f<number;f++) {
      const fy=y-f*8;
      out+=`<path d="M${num(x)} ${fy} C${num(x+13)} ${fy-4} ${num(x+12)} ${fy-14} ${num(x+5)} ${fy-20} C${num(x+9)} ${fy-12} ${num(x+7)} ${fy-8} ${num(x)} ${fy-7} Z" fill="#111"/>`;
    }
    return out;
  }

  function beamGroups(notes,groupBeats=1) {
    const groups=[];let group=[];
    function flush(){if(group.length)groups.push(group);group=[];}
    notes.forEach((n,i)=>{
      if(n.type==='rest'||flagsFor(n.duration)===0){flush();return;}
      if(group.length) {
        const previous=notes[group[group.length-1]];
        if(Math.floor((n.beat+0.0001)/groupBeats)!==Math.floor((previous.beat+0.0001)/groupBeats)||Math.abs(previous.beat+previous.duration-n.beat)>0.001)flush();
      }
      group.push(i);
    });flush();return groups;
  }

  function renderMeasure(S,m,level,x,width,y,guides) {
    const meter=S.meter||[4,4],beatUnit=4/meter[1],barBeats=meter[0]*beatUnit;
    const names=namesFor(S),count=names.length,notes=m.notes[level],layout=measureLayout(notes,x,width,barBeats),bottom=y+(count-1)*STRING_GAP,beamY=bottom+38;
    const section=S.sections.find(s=>s.startBar===m.index);
    let out=`<g class="full-score-measure" data-full-bar="${m.index}" data-event-count="${notes.length}" data-note-count="${notes.filter(n=>n.type!=='rest').length}">`;
    out+=`<title>${esc(m.index+'마디 · '+notes.map(n=>n.type==='rest'?`${n.duration/beatUnit}박 쉼`:n.type==='ghost'?`${n.duration/beatUnit}박 뮤트음`:`${names[n.string]}줄 ${n.fret}프렛 ${n.duration/beatUnit}박${guides&&n.leftFinger!==undefined?' 왼손 '+n.leftFinger:''}${guides&&n.rightHand?' 오른손 '+n.rightHand:''}`).join(', '))}</title>`;
    out+=`<rect class="full-score-measure-bg" x="${num(x)}" y="${y-48}" width="${num(width)}" height="${(count-1)*STRING_GAP+(guides?132:98)}" fill="none"/>`;
    if(section)out+=text(x+5,y-58,`[${fitText(section.label,Math.floor(width/7)-3)}]`,'class="fs-section"');
    out+=text(x+4,y-7,m.index,'class="fs-bar-number"');
    // Separate chord-label lanes only where neighboring labels would collide.
    const lanes=[-Infinity,-Infinity];
    m.chords.forEach(c=>{
      const labelWidth=Math.max(13,c.symbol.length*7.2),cx=Math.max(x+12,Math.min(x+width-labelWidth-5,layout.atBeat(c.beat)-4));
      const lane=cx>=lanes[0]+6?0:1;lanes[lane]=cx+labelWidth;
      out+=text(cx,y-31+lane*15,c.symbol,`class="fs-chord" data-chord-beat="${c.beat}"`);
    });
    const groups=beamGroups(notes,meter[1]===8&&meter[0]===6?1.5:beatUnit),beamed=new Set(groups.filter(g=>g.length>1).flat());
    notes.forEach((n,i)=>{
      const nx=layout.xs[i],fy=y+(count-1-(n.string??0))*STRING_GAP;
      out+=`<g class="fs-event" data-note-index="${i}" data-type="${n.type}" data-beat="${n.beat}" data-duration="${n.duration}"${n.type!=='rest'?` data-string="${n.string}" data-fret="${n.fret}"`:''}>`;
      if(n.tuplet===3)out+=text(nx,y-17,'3','font-size="12" font-style="italic" text-anchor="middle" fill="#322d3a"');
      if(n.type==='rest')out+=restMark(notes.length===1&&Math.abs(n.duration-barBeats)<.001?{duration:4}:n,nx,y);
      else {
        const number=n.type==='ghost'?'×':n.fret,w=glyphWidth(n);
        out+=`<rect x="${num(nx-w/2)}" y="${fy-10}" width="${num(w)}" height="20" fill="white"/>`;
        out+=text(nx,fy+6.5,number,'class="fs-fret" text-anchor="middle"');
        if(n.tieToNext){const tx=i+1<notes.length?layout.xs[i+1]-8:x+width-4;if(tx>nx+10)out+=`<path d="M${num(nx+8)} ${num(fy+7)} Q${num((nx+8+tx)/2)} ${num(fy+22)} ${num(tx)} ${num(fy+7)}" fill="none" stroke="#111" stroke-width="1.3"/>`;}
        if(n.tieFromPrevious&&i===0&&nx>x+13)out+=`<path d="M${num(x+4)} ${num(fy+7)} Q${num((x+nx)/2)} ${num(fy+19)} ${num(nx-8)} ${num(fy+7)}" fill="none" stroke="#111" stroke-width="1.3"/>`;
        if(baseDuration(n.duration)<4) {
          out+=line(nx,bottom+8,nx,beamY,'class="fs-stem"');
          // Double stems distinguish half notes from quarter notes in TAB.
          if(baseDuration(n.duration)===2)out+=line(nx+3.5,bottom+8,nx+3.5,beamY,'class="fs-stem"');
          if(!beamed.has(i))out+=singleFlag(nx,beamY,flagsFor(n.duration));
        }
        if(isDotted(n.duration))out+=dot(nx+9,bottom+22);
        if(guides){
          if(n.leftFinger!==undefined)out+=text(nx,beamY+20,`${n.leftFinger}${n.shift?'↗':''}`,`class="fs-finger" text-anchor="middle" data-left-finger="${n.leftFinger}"`);
          if(n.rightHand)out+=text(nx,beamY+36,n.rightHand,`class="fs-finger" text-anchor="middle" data-right-hand="${n.rightHand}"`);
          else if(techniqueSymbols[n.technique])out+=text(nx,beamY+36,techniqueSymbols[n.technique],'class="fs-finger" text-anchor="middle"');
        }else if(techniqueSymbols[n.technique])out+=text(nx+10,fy-10,techniqueSymbols[n.technique],'class="fs-technique"');
      }
      out+='</g>';
    });
    for(const group of groups)if(group.length>1) {
      const first=group[0],last=group[group.length-1];
      out+=line(layout.xs[first],beamY,layout.xs[last],beamY,'class="fs-beam"');
      group.forEach((i,j)=>{
        if(flagsFor(notes[i].duration)<2)return;
        const next=group[j+1],previous=group[j-1];
        if(next!==undefined&&flagsFor(notes[next].duration)>=2)out+=line(layout.xs[i],beamY-8,layout.xs[next],beamY-8,'class="fs-beam"');
        else if(previous===undefined||flagsFor(notes[previous].duration)<2) {
          const direction=next!==undefined?1:-1;
          const neighbor=direction>0?next:previous;
          const length=Math.min(11,Math.abs(layout.xs[neighbor]-layout.xs[i])*0.38);
          out+=line(layout.xs[i],beamY-8,layout.xs[i]+direction*length,beamY-8,'class="fs-beam"');
        }
      });
    }
    return out+'</g>';
  }

  function renderSystem(S,measures,level,barsPerSystem,systemIndex,y,guides) {
    const names=namesFor(S),count=names.length,staffHeight=(count-1)*STRING_GAP,width=(STAFF_RIGHT-BAR_LEFT)/barsPerSystem,end=BAR_LEFT+width*measures.length;
    let out=`<g class="full-score-system" data-start-bar="${measures[0].index}" data-end-bar="${measures[measures.length-1].index}">`;
    for(let s=0;s<count;s++) {
      out+=line(STAFF_LEFT,y+s*STRING_GAP,end,y+s*STRING_GAP,`class="fs-line" data-tab-string="${count-1-s}"`);
      out+=text(STAFF_LEFT-12,y+s*STRING_GAP+4.5,names[count-1-s],'class="fs-string" text-anchor="end"');
    }
    out+=line(STAFF_LEFT,y,STAFF_LEFT,y+staffHeight,'class="fs-bar-line"');
    if(systemIndex===0){out+=text(88,y+19,(S.meter||[4,4])[0],'class="fs-meter" text-anchor="middle"');out+=text(88,y+41,(S.meter||[4,4])[1],'class="fs-meter" text-anchor="middle"');}
    else ['T','A','B'].forEach((letter,i)=>{out+=text(87,y+9+i*16,letter,'class="fs-tab-clef" text-anchor="middle"');});
    measures.forEach((m,i)=>{
      const x=BAR_LEFT+i*width;
      if(i>0)out+=line(x,y,x,y+staffHeight,'class="fs-bar-line"');
      out+=renderMeasure(S,m,level,x,width,y,guides);
    });
    out+=line(end,y,end,y+staffHeight,'class="fs-bar-line"');
    if(measures[measures.length-1].index===S.measures.length)out+=line(end-4,y,end-4,y+staffHeight,'stroke="#111" stroke-width="3.4"');
    if(guides){out+=text(BAR_LEFT-15,y+staffHeight+58,'LH','class="fs-finger" text-anchor="end"');out+=text(BAR_LEFT-15,y+staffHeight+74,'RH','class="fs-finger" text-anchor="end"');}
    return out+'</g>';
  }

  const styles = `.full-score-page-svg text{font-family:"Noto Sans KR","Noto Sans CJK KR",Arial,sans-serif;fill:#111}.full-score-page-svg .fs-title{font-size:33px;font-weight:600}.full-score-page-svg .fs-subtitle{font-size:20px}.full-score-page-svg .fs-artist{font-size:17px}.full-score-page-svg .fs-level{font-size:18px;font-weight:600}.full-score-page-svg .fs-meta{font-size:15px}.full-score-page-svg .fs-section{font-size:14px;font-weight:600}.full-score-page-svg .fs-chord{font-family:Arial,sans-serif;font-size:13px}.full-score-page-svg .fs-bar-number{font-family:Arial,sans-serif;font-size:12px}.full-score-page-svg .fs-fret{font-family:Arial,sans-serif;font-size:20px;font-weight:400}.full-score-page-svg .fs-string{font-family:Arial,sans-serif;font-size:12px;fill:#555}.full-score-page-svg .fs-meter{font-family:Georgia,serif;font-size:24px;font-weight:700}.full-score-page-svg .fs-tab-clef{font-family:Arial,sans-serif;font-size:15px;font-weight:600}.full-score-page-svg .fs-line{stroke:#222;stroke-width:1}.full-score-page-svg .fs-bar-line{stroke:#111;stroke-width:1.2}.full-score-page-svg .fs-stem{stroke:#111;stroke-width:1.5}.full-score-page-svg .fs-beam{stroke:#111;stroke-width:4;stroke-linecap:butt}.full-score-page-svg .fs-finger{font-family:Arial,sans-serif;font-size:11px;fill:#475145}.full-score-page-svg .fs-technique{font-family:Arial,sans-serif;font-size:11px}.full-score-page-svg .fs-footer{font-size:12px;fill:#444}`;

  function render(S,requestedLevel,options={}) {
    const level=['starter','beginner','intermediate','advanced'].includes(requestedLevel)?requestedLevel:'beginner';
    // Dense two-digit fret patterns need fewer bars per line, not smaller or
    // overlapping numbers. Preserve a consistent system width across the score.
    const widest=S.measures.reduce((max,m)=>{
      const notes=m.notes[level];
      const required=notes.reduce((sum,n,i)=>sum+(i===notes.length-1?13:(glyphWidth(n)+glyphWidth(notes[i+1]))/2+8),40);
      return Math.max(max,required);
    },0);
    const barsPerSystem=Math.max(1,Math.min(level==='advanced'?3:4,Math.floor((STAFF_RIGHT-BAR_LEFT)/Math.max(1,widest))));
    const names=namesFor(S),count=names.length,staffHeight=(count-1)*STRING_GAP;
    const guides=options.showFingering!==false&&S.measures.some(m=>m.notes[level].some(n=>n.leftFinger!==undefined||n.rightHand));
    const systemGap=Math.max(174,staffHeight+(guides?150:100));
    const systemsPerPage=Math.max(1,Math.floor((1270-SYSTEM_TOP-staffHeight-(guides?84:40))/systemGap)+1);
    const systems=[];
    for(let i=0;i<S.measures.length;i+=barsPerSystem)systems.push(S.measures.slice(i,i+barsPerSystem));
    const pageCount=Math.ceil(systems.length/systemsPerPage),name=LEVEL_NAMES[level]||level;
    let html='';
    for(let page=0;page<pageCount;page++) {
      const rows=systems.slice(page*systemsPerPage,(page+1)*systemsPerPage),first=rows[0][0].index,last=rows[rows.length-1].at(-1).index;
      let svg=`<svg xmlns="http://www.w3.org/2000/svg" class="full-score-page-svg" viewBox="0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}" role="img" aria-label="${esc(`${S.title} ${name} 전체 베이스 TAB ${page+1}/${pageCount}쪽, ${first}–${last}마디`)}"><style>${styles}</style><rect width="1000" height="1414" fill="white"/>`;
      const titles=titleLines(`${S.title} · Bass TAB`);
      titles.forEach((title,i)=>{svg+=text(500,titles.length===1?76:57+i*34,title,`class="fs-title" text-anchor="middle"${titles.length>1?' style="font-size:26px"':''}`);});
      svg+=text(500,titles.length===1?111:121,fitText(S.originalTitle,80),'class="fs-subtitle" text-anchor="middle"');
      svg+=text(500,titles.length===1?143:149,fitText(S.artist,94),'class="fs-artist" text-anchor="middle"');
      svg+=text(500,177,`${name} · ${S.measures.length}마디 전체 악보`,'class="fs-level" text-anchor="middle"');
      svg+=text(STAFF_LEFT,211,`${(S.meter||[4,4]).join('/')}  ·  ♩ = ${S.bpm}  ·  ${count}현 표준 튜닝 ${names.join('–')}`,'class="fs-meta"');
      svg+=text(STAFF_RIGHT,211,`${first}–${last}마디`,'class="fs-meta" text-anchor="end"');
      rows.forEach((row,i)=>{svg+=renderSystem(S,row,level,barsPerSystem,page*systemsPerPage+i,SYSTEM_TOP+i*systemGap,guides);});
      if(guides)svg+=text(500,1289,'추천 운지: LH 0 개방현 · 1 검지 · 2 중지 · 3 약지 · 4 새끼 / RH i 검지 · m 중지 · T 슬랩 · P 팝 / ↗ 손 이동','class="fs-footer" text-anchor="middle"');
      svg+=text(500,1312,'리듬: 겹기둥은 2분음표 · 기둥 없음은 온음표 · 점은 길이의 절반 추가 · ×는 뮤트음','class="fs-footer" text-anchor="middle"');
      svg+=text(500,1336,S.provenance?.sessionKind?'베이스 분리 채보 · 상급은 감지한 리듬, 초급과 중급은 연습용 편곡 · 음높이와 리듬은 원음으로 확인하세요.':S.kind==='automatic_low_register_draft'?'자동 저음 분석 초안 · 운지와 연주법은 연습용 제안이며 원곡 기법의 자동 판별이 아닙니다.':'코드 흐름에 맞춰 새로 쓴 연습용 반주 편곡 · 원곡 베이스의 완전 채보가 아닙니다.','class="fs-footer" text-anchor="middle"');
      svg+=text(STAFF_LEFT,1371,fitText([S.artist,S.originalTitle||S.title].filter(Boolean).join(' / '),104),'class="fs-footer"');
      svg+=text(STAFF_RIGHT,1371,`${page+1} / ${pageCount}`,'class="fs-footer" text-anchor="end"');
      svg+='</svg>';
      html+=`<article class="full-score-page" data-page="${page+1}" data-score-level="${level}" aria-label="${name} 전체 악보 ${page+1}쪽">${svg}</article>`;
    }
    return {html,pageCount,systemCount:systems.length,measureCount:S.measures.length};
  }

  window.BassFullScore={render,measureLayout};
})();
