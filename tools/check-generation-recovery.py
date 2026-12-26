"""Synthetic Chromium integration. RUN_REMOTE_STEM=1 exercises the actual CDN failure in a restricted environment."""
import math
import os
import pathlib
import struct
import subprocess
import tempfile
import threading
import wave
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):
        pass

def tone(path,seconds,frequency=55):
    rate=8000
    with wave.open(str(path),'wb') as out:
        out.setparams((1,2,rate,0,'NONE','not compressed'))
        block=b''.join(struct.pack('<h',int(9500*math.sin(2*math.pi*frequency*i/rate)) if i%4000<3000 else 0) for i in range(rate))
        for _ in range(int(seconds)):
            out.writeframesraw(block)
        out.writeframes(block[:2*round((seconds%1)*rate)])

server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory='dist'))
threading.Thread(target=server.serve_forever,daemon=True).start()
fixture=subprocess.check_output(['node','-e',"""
const a=require('./dist/audio-analysis.js');
const notes=[0,1,2].map(start=>({start,end:start+.6,midi:33,confidence:.99}));
const score=a.compose({events:notes,duration:4,bpm:120,firstDownbeat:0,meter:[4,4],stringCount:4},{title:'Original synthetic project'});
process.stdout.write('window.BASS_SCORE='+JSON.stringify(score));
"""],text=True)
with sync_playwright() as pw, tempfile.TemporaryDirectory() as tmp:
    b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
    p=b.new_page(viewport={'width':390,'height':820})
    p.route('**/score-data.js*',lambda r:r.fulfill(body=fixture,content_type='application/javascript'))
    p.route('**/scores/**',lambda r:r.abort())
    p.add_init_script("""window.workerLog=[];const Native=Worker;
    window.Worker=class extends Native {constructor(url,opts){super(url,opts);this.entry={url:String(url),ended:false};workerLog.push(this.entry);}
    terminate(){this.entry.ended=true;return super.terminate();}};""")
    failures=[]
    p.on('requestfailed',lambda r:failures.append((r.url.split('?')[0],r.failure)))
    p.goto(f'http://127.0.0.1:{server.server_port}/#synthetic')
    p.wait_for_function('window.BassPractice && window.BassTabLibrary')
    p.evaluate("""()=>BassTabLibrary.save({format:'bass-practice-project',version:1,name:'Kept',score:BassPractice.getScore()})""")
    p.evaluate('async()=>BassGenerator.openSaved((await BassTabLibrary.list())[0].id)')
    original=p.evaluate('BassPractice.getScore()')
    saved=p.evaluate('BassTabLibrary.exportAll()')
    p.locator('#studioTabCreate').click()
    p.locator('#fileSourceBtn').click()
    choose=p.locator('#generatorAudioInput')
    run=p.locator('#generateTabBtn')
    msg=p.locator('#generationStatus')
    def error(fragment):
        p.wait_for_function("s=>document.querySelector('#generationStatus').dataset.state==='error' && document.querySelector('#generationStatus').textContent.includes(s) && !document.querySelector('#generateTabBtn').disabled",arg=fragment,timeout=80000)
        assert not p.locator('#generationProgressWrap').is_visible()
        assert p.evaluate('BassPractice.getScore()')==original
        assert p.evaluate('BassTabLibrary.exportAll().then(b=>b.projects)')==saved['projects']
    def audio(name,seconds):
        path=pathlib.Path(tmp)/name
        tone(path,seconds)
        return str(path)
    choose.set_input_files(dict(name='broken.wav',mimeType='audio/wav',buffer=b'broken PCM'))
    run.click()
    error('읽지 못')
    choose.set_input_files(audio('too-long.wav',480.25))
    run.click()
    error('8분')
    assert p.evaluate('workerLog.length')==0
    # Pause file reading only for the boundary test: metadata must pass 480s,
    # without decoding an eight-minute buffer or running an eight-minute model.
    p.evaluate("""()=>{const read=File.prototype.arrayBuffer;File.prototype.arrayBuffer=function(){
      if(this.name==='boundary.wav'){window.boundaryRead=true;return new Promise(r=>window.releaseRead=()=>r(new ArrayBuffer(0)));}
      return read.call(this);};}""")
    choose.set_input_files(audio('boundary.wav',480))
    run.click()
    p.wait_for_function('window.boundaryRead')
    p.locator('#cancelGenerationBtn').click()
    p.evaluate('releaseRead()')
    assert '취소' in msg.inner_text()
    good=audio('new.wav',4)
    choose.set_input_files(good)
    if not os.getenv('RUN_REMOTE_STEM'):
        p.route('**/stem-worker.mjs*',lambda r:r.fulfill(content_type='application/javascript',body="onmessage=({data})=>postMessage({id:data.id,type:'error',message:'Failed to fetch dynamically imported module (test double)'})"))
    run.click()
    error('분리')
    print('separation failure:',msg.inner_text(),failures,flush=True)
    assert p.locator('#generatorPrecision').input_value()=='isolated'
    assert p.evaluate("workerLog.length===1 && workerLog[0].ended && workerLog[0].url.includes('stem-worker')")
    p.locator('#recoverWithStem').click()
    assert p.locator('#bassStemInput').evaluate('el=>el===document.activeElement')
    assert not p.locator('#separationRecovery').is_visible()
    # No progress and no success message: deterministic startup stall.
    p.route('**/stem-worker.mjs*',lambda r:r.fulfill(content_type='application/javascript',body='self.onmessage=()=>{}'))
    p.clock.install()
    run.click()
    p.wait_for_function('workerLog.length===2')
    p.clock.fast_forward(61000)
    error('응답이 멈')
    p.locator('#recoverWithFast').click()
    assert p.locator('#generatorPrecision').input_value()=='fast' and p.evaluate('workerLog.length')==2
    # Cancel a stalled DSP worker then select another file without waiting.
    def stall(r):
        r.fulfill(content_type='application/javascript',body='self.onmessage=()=>{}')
    p.route('**/audio-analysis-worker.js*',stall)
    run.click()
    p.wait_for_function('workerLog.length===3')
    assert run.is_disabled() and choose.is_disabled()
    p.locator('#cancelGenerationBtn').click()
    assert p.evaluate('workerLog.every(w=>w.ended)')
    assert p.evaluate('BassPractice.getScore()')==original
    p.unroute('**/audio-analysis-worker.js*',stall)
    choose.set_input_files(good)
    replacement=audio('replacement.wav',5)
    choose.set_input_files(replacement)
    run.click()
    p.wait_for_function("BassPractice.getScore().title==='replacement' && !document.querySelector('#generateTabBtn').disabled")
    assert '빠른 혼합 DSP' in p.locator('#generationSummary').inner_text()
    assert p.evaluate("workerLog.length===4 && workerLog.every(w=>w.ended)")
    kept=p.evaluate("BassTabLibrary.exportAll().then(b=>b.projects.find(p=>p.name==='Kept'))")
    assert kept['score']==original
    assert len(p.evaluate('BassTabLibrary.list()'))==2
    # Follow the other recovery button end-to-end; separation error is injected,
    # subsequent paired-WAV decoding, DSP, score creation and save are real.
    p.locator('#studioTabCreate').click()
    choose.set_input_files(good)
    p.locator('#generatorPrecision').select_option('isolated')
    p.route('**/stem-worker.mjs*',lambda r:r.fulfill(content_type='application/javascript',body="onmessage=({data})=>postMessage({id:data.id,type:'error',message:'Failed to fetch (test double)'})"))
    run.click()
    p.wait_for_function("!document.querySelector('#separationRecovery').hidden && !document.querySelector('#generateTabBtn').disabled")
    p.locator('#recoverWithStem').click()
    p.locator('#bassStemInput').set_input_files(audio('paired.wav',4))
    run.click()
    p.wait_for_function("BassPractice.getScore().provenance?.source?.separation==='paired-stem'")
    assert '연결한 분리 베이스' in p.locator('#generationSummary').inner_text()
    print('PASS explicit paired-file recovery',flush=True)
    print('PASS corrupt/480.25s rejected; 480s metadata accepted then cancelled; startup timeout; explicit fast retry; worker cleanup and original preserved',flush=True)
    b.close()
server.shutdown()
