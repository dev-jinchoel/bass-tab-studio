import json,pathlib,threading,math,wave,struct,tempfile,subprocess
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from functools import partial
import os
from playwright.sync_api import sync_playwright
class Quiet(SimpleHTTPRequestHandler):
 def log_message(self,*a):pass
srv=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory='dist'))
threading.Thread(target=srv.serve_forever,daemon=True).start()
with sync_playwright() as pw,tempfile.TemporaryDirectory() as d:
 score_js=subprocess.check_output(['node','-e',"""
 const a=require('./dist/audio-analysis.js'),rate=22050;
 const signal=Float32Array.from({length:rate*4},(_,i)=>{
   const t=i/rate-.2;return t>=0&&t%1<.8?.45*Math.sin(2*Math.PI*55*t):0;
 });
 const score=a.compose(a.analyze(signal,rate,{mode:'bass',stringCount:4}),{bpm:120,firstDownbeat:.2,title:'Synthetic QA'});
 for(const n of score.measures[0].notes.advanced)if(n.type==='note')n.reviewReason='pitch_disagreement';
 process.stdout.write('window.BASS_SCORE='+JSON.stringify(score));
 """],text=True)
 b = pw.chromium.launch(executable_path=os.environ['CHROMIUM_EXECUTABLE']) if os.getenv('CHROMIUM_EXECUTABLE') else pw.firefox.launch()
 for width in [320,390,1280]:
  p=b.new_page(viewport={'width':width,'height':820})
  p.route('**/score-data.js*',lambda route:route.fulfill(body=score_js,content_type='application/javascript'))
  p.route('**/scores/**',lambda route:route.abort())
  p.goto(f'http://127.0.0.1:{srv.server_port}/#synthetic')
  p.locator('button[data-level=advanced]').click()
  p.evaluate("BassPractice.setLoopRange({startBar:1,endBar:2,enabled:true})")
  p.locator('#publicReviewPriority summary').click()
  priority=p.locator('#publicReviewBars button').first
  priority.focus()
  transport="()=>{const s=BassPractice.getState();return [s.playing,s.pos,s.loop,s.loopStart,s.loopEnd]}"
  prior=p.evaluate(transport)
  priority.press('Enter')
  assert p.evaluate(transport)==prior and p.locator('#inspectNoteSelect').evaluate('e=>e===document.activeElement')
  p.locator('#reviewPitch').click()
  assert p.evaluate(transport)==prior
  print(width,'priority keyboard focus and loop/position preservation passed',flush=True)
  p.locator('#inspectCurrent').click()
  beat=float(p.locator('#inspectNoteSelect').input_value())
  note=p.evaluate('b=>BassPractice.getScore().measures[0].notes.advanced.find(n=>n.beat===b)',beat)
  start=.2+beat*.5;dur=note['duration']*.5
  for tag,length in [('hold',dur*.96),('intrusion',dur*.32)]:
   wav=pathlib.Path(d)/(tag+'.wav');rate=22050
   with wave.open(str(wav),'wb') as out:
    out.setparams((1,2,rate,0,'NONE','not compressed'))
    pcm=bytearray()
    for i in range(rate*4):
     t=i/rate-start;phase=2*math.pi*55*t
     value=(.44*math.sin(phase)+.13*math.sin(2*phase))*min(1,t/.012,(length-t)/.025) if 0<=t<length else 0
     pcm.extend(struct.pack('<h',round(30000*value)))
    out.writeframes(pcm)
   p.locator('#localAudioInput').set_input_files(str(wav))
   p.wait_for_function("BassPractice.getState().source==='local'")
   p.locator('#inspectCurrent').click()
   before=p.evaluate('JSON.stringify(BassPractice.getScore())')
   p.locator('#publicReviewAligned').check()
   p.locator('#publicReviewCheck').click()
   assert '연주 악기를 구분' in p.locator('#publicReviewResult').inner_text()
   p.locator('#reviewSource').select_option('solo')
   p.locator('#publicReviewAligned').check()
   p.locator('#publicReviewCheck').click()
   p.wait_for_function("document.querySelector('#publicReviewResult').textContent.includes('후보') && !document.querySelector('#publicReviewCheck').disabled")
   message=p.locator('#publicReviewResult').inner_text();print(width,tag,message,flush=True)
   assert ('확인한' in message if tag=='hold' else '65%에 미치지 못했어요' in message)
   if tag=='hold':
    p.locator('#barReview summary').click()
    checks=p.locator('#barReviewNotes input')
    assert checks.count()>=2
    p.route('**/review-range-worker.js*',lambda r:r.fulfill(content_type='application/javascript',body=pathlib.Path('dist/review-range-worker.js').read_text()+';const analyze=self.onmessage;self.onmessage=e=>setTimeout(()=>analyze(e),450);'))
    batch=p.locator('#barReviewRun')
    batch.focus()
    scroll=p.evaluate('scrollY')
    position=p.evaluate(transport)
    batch.press('Enter')
    p.wait_for_function("document.querySelector('#publicReviewResult').textContent.includes('검사 완료')")
    results=p.locator('#barReviewRows li')
    assert results.count()==2 and '같은 음높이 후보' in results.first.inner_text() and '후보 보류' in results.last.inner_text()
    assert '음원 ' in results.last.inner_text()
    assert p.evaluate(transport)==position and abs(p.evaluate('scrollY')-scroll)<=1
    results.last.locator('button').click()
    assert results.count()==2 and '후보 보류' in p.locator('#publicReviewResult').inner_text()
    checks.last.uncheck()
    p.locator('#publicReviewAligned').check()
    batch.click()
    p.wait_for_function("document.querySelector('#publicReviewResult').textContent.includes('1음 검사 완료')")
    assert results.count()==1
    batch.click()
    p.locator('#barReviewCancel').click()
    p.wait_for_timeout(600)
    assert results.count()==0 and '취소' in p.locator('#publicReviewResult').inner_text()
    p.locator('#publicReviewAligned').check()
    batch.click()
    p.evaluate("document.querySelector('button[data-level=beginner]').click()")
    p.wait_for_timeout(600)
    assert results.count()==0 and not p.locator('#publicReviewResult').inner_text()
    p.locator('button[data-level=advanced]').click()
    print(width,'two-note queue, subset, evidence, focus and cancel passed',flush=True)
   assert before==p.evaluate('JSON.stringify(BassPractice.getScore())')
  p.locator('#mixerDisclosure > summary').click()
  p.locator('.sync-settings > summary').click()
  p.evaluate("document.querySelector('#barReviewRun').click()")
  p.locator('#offsetLaterBtn').click()
  p.wait_for_timeout(600)
  assert p.locator('#barReviewRows li').count()==0
  assert not p.locator('#publicReviewAligned').is_checked()
  assert not p.locator('#publicReviewResult').inner_text()
  print(width,'offset reset passed',flush=True)
  original=p.evaluate('BassPractice.validateScore(BassPractice.getScore())')
  p.locator('[data-pitch-delta="1"]').click()
  p.wait_for_function("!BassGenerator.getActivityState().active")
  edited=p.evaluate('BassPractice.getScore()')
  assert edited['measures']!=original['measures']
  assert p.evaluate('BassGenerator.undoEdit()')
  undone=p.evaluate('BassPractice.getScore().measures')
  assert undone==original['measures']
  assert p.evaluate('BassGenerator.redoEdit()')
  assert p.evaluate('BassPractice.getScore().measures')==edited['measures']
  p.locator('#studioTabCreate').click()
  with p.expect_download() as event:p.locator('#exportProjectBtn').click()
  backup=pathlib.Path(d)/'backup.json';event.value.save_as(str(backup))
  assert json.loads(backup.read_text())['score']['measures']==edited['measures']
  fresh=b.new_page(viewport={'width':width,'height':820})
  fresh.route('**/score-data.js*',lambda route:route.fulfill(body=score_js,content_type='application/javascript'))
  fresh.route('**/scores/**',lambda route:route.abort())
  fresh.goto(f'http://127.0.0.1:{srv.server_port}/#synthetic')
  fresh.locator('#projectImportInput').set_input_files(str(backup))
  fresh.wait_for_function("m=>JSON.stringify(BassPractice.getScore().measures)===JSON.stringify(m)",arg=edited['measures'])
  print(width,'edit/undo/redo and clean-profile JSON import passed',flush=True)
  fresh.locator('#localAudioInput').set_input_files(str(wav))
  fresh.locator('button[data-level=advanced]').click()
  fresh.locator('#inspectCurrent').click()
  short=pathlib.Path(d)/'short.wav'
  with wave.open(str(short),'wb') as out:
   out.setparams((1,2,rate,0,'NONE','not compressed'))
   out.writeframes(bytes(rate*2))
  picker=fresh.locator('#reviewStemInput')
  with fresh.expect_file_chooser() as chooser:picker.click()
  chooser.value.set_files(str(short))
  fresh.wait_for_function("document.querySelector('#reviewStemStatus').textContent.includes('3.00초')")
  fresh.locator('#publicReviewAligned').check()
  fresh.locator('#publicReviewCheck').click()
  assert '후보 보류' in fresh.locator('#publicReviewResult').inner_text()
  picker.set_input_files(str(pathlib.Path(d)/'hold.wav'))
  fresh.wait_for_function("document.querySelector('#reviewStemStatus').textContent.includes('길이 확인 완료')")
  assert not fresh.locator('#publicReviewAligned').is_checked()
  fresh.locator('#inspectStem').click()
  fresh.locator('#publicReviewAligned').check()
  fresh.locator('#publicReviewCheck').click()
  fresh.wait_for_function("document.querySelector('#publicReviewResult').textContent.includes('다시 연결한 베이스 트랙')")
  # Delay file decoding so changing the target happens before the old result.
  fresh.evaluate("""() => {const native=File.prototype.arrayBuffer;
   File.prototype.arrayBuffer=async function(){await new Promise(r=>setTimeout(r,600));return native.call(this);};}""")
  fresh.locator('#publicReviewCheck').click()
  fresh.locator('#closeInspector').click()
  fresh.locator('#inspectCurrent').click()
  fresh.wait_for_timeout(900)
  assert not fresh.locator('#publicReviewResult').inner_text()
  fresh.locator('#localAudioInput').set_input_files(str(pathlib.Path(d)/'hold.wav'))
  fresh.wait_for_function("document.querySelector('#reviewStemStatus').textContent===''")
  assert not fresh.locator('#publicReviewAligned').is_checked()
  print(width,'restored project: mismatch held, matching stem reviewed, delayed result discarded, replacement reset',flush=True)
  picker.set_input_files(str(pathlib.Path(d)/'hold.wav'))
  fresh.wait_for_function("document.querySelector('#reviewStemStatus').textContent.includes('길이 확인 완료')")
  another=json.loads(backup.read_text())
  another['score']['title']='Independent fixture B'
  other_file=pathlib.Path(d)/'another.json'
  other_file.write_text(json.dumps(another))
  fresh.locator('#projectImportInput').set_input_files(str(other_file))
  fresh.wait_for_function("BassPractice.getScore().title==='Independent fixture B'")
  assert not fresh.locator('#reviewStemStatus').inner_text()
  assert not fresh.locator('#publicReviewResult').inner_text()
  print(width,'song switch reset passed',flush=True)
  fresh.close()
  # A paired file with a distinct, lower background tests source routing.
  stem=pathlib.Path(d)/'bass.wav'
  mix=pathlib.Path(d)/'mix.wav'
  for path,background in [(stem,0),(mix,.48)]:
   with wave.open(str(path),'wb') as out:
    out.setparams((1,2,rate,0,'NONE','not compressed'))
    pcm=bytearray()
    for i in range(rate*8):
     t=i/rate
     tone=.29*math.sin(2*math.pi*73.42*t) if t>=.2 and (t-.2)%1<.8 else 0
     pcm.extend(struct.pack('<h',round(30000*(tone+background*math.sin(2*math.pi*41.2*t)))))
    out.writeframes(pcm)
  p.locator('#fileSourceBtn').click()
  p.locator('#generatorAudioInput').set_input_files(str(mix))
  p.locator('#generatorPrecision').select_option('fast')
  p.locator('#generateTabBtn').click()
  p.wait_for_function("BassPractice.getAudioFile()?.name==='mix.wav' && BassPractice.getScore().analysis?.mode==='mixed'")
  p.locator('#inspectCurrent').click()
  assert '빠른 합주 채보' in p.locator('#inspectorReason').inner_text()
  p.locator('#publicReviewAligned').check()
  p.locator('#publicReviewCheck').click()
  assert '후보 보류' in p.locator('#publicReviewResult').inner_text()
  p.locator('#reviewStemInput').set_input_files(str(stem))
  p.wait_for_function("document.querySelector('#reviewStemStatus').textContent.includes('길이 확인 완료')")
  p.locator('#publicReviewAligned').check()
  p.locator('#publicReviewCheck').click()
  p.wait_for_function("document.querySelector('#publicReviewResult').textContent.includes('다시 연결한 베이스 트랙')")
  print(width,'mixed fast draft to separate review track passed',flush=True)
  p.locator('#studioTabCreate').click()
  p.locator('#bassStemInput').set_input_files(str(stem))
  p.locator('#generateTabBtn').click()
  p.wait_for_function("BassGenerator.getReviewStem()?.name==='bass.wav'")
  p.locator('#inspectCurrent').click()
  p.locator('#publicReviewAligned').check()
  p.locator('#publicReviewCheck').click()
  p.wait_for_function("document.querySelector('#publicReviewResult').textContent.includes('연결한 베이스 트랙')")
  assert '악보와 같은 음높이' in p.locator('#publicReviewResult').inner_text()
  print(width,'paired input selected bass stem in review',flush=True)
  gen=b.new_page(viewport={'width':width,'height':820})
  gen.route('**/score-data.js*',lambda route:route.fulfill(body=score_js,content_type='application/javascript'))
  gen.route('**/scores/**',lambda route:route.abort())
  gen.goto(f'http://127.0.0.1:{srv.server_port}/#synthetic')
  new_wav=pathlib.Path(d)/'opening-note.wav'
  starts=[0,.5,1,1.25,2,2.5,3,3.5]
  pitches=[40,40,45,38,43,43,35,40]
  samples=[0]*int(rate*5)
  for pitch,begin,length in zip(pitches,starts,[.33,.22,.144,.4,.25,.2,.27,.32]):
   f=440*2**((pitch-69)/12)
   for i in range(math.ceil(begin*rate),math.ceil((begin+length)*rate)):
    t=i/rate-begin
    phase=2*math.pi*f*t
    samples[i]=round(32767*.42*min(1,t/.006,(length-t)/.012)*math.exp(-2*t)*(math.sin(phase)+.32*math.sin(2*phase)))
  with wave.open(str(new_wav),'wb') as out:
   out.setparams((1,2,rate,0,'NONE','not compressed'))
   out.writeframes(struct.pack('<'+'h'*len(samples),*samples))
  gen.locator('#studioTabCreate').click()
  gen.locator('#fileSourceBtn').click()
  gen.locator('#generatorAudioInput').set_input_files(str(new_wav))
  gen.locator('.builder-options > summary').click()
  gen.locator('#generatorMode').select_option('bass')
  gen.locator('#generatorStrings').select_option('4')
  gen.locator('#generatorBpm').fill('')
  gen.locator('#generatorStart').fill('')
  gen.locator('#generateTabBtn').click()
  gen.wait_for_function("BassPractice.getScore().title.includes('opening-note')")
  result=gen.evaluate('BassPractice.getScore()')
  actual=[(n['midi'],result['firstDownbeat']+(m*4+n['beat'])*60/result['bpm']) for m,bar in enumerate(result['measures']) for n in bar['notes']['advanced'] if n['type']=='note' and not n.get('tieFromPrevious')]
  assert len(actual)==8 and all(pitch==det and abs(t-start)<=.05 for (det,t),pitch,start in zip(actual,pitches,starts)),actual
  print(width,'new solo tab from WAV, auto beat and 8/8 pitch+onset passed',flush=True)
  gen.close()
  p.close()
 b.close()
srv.shutdown()
