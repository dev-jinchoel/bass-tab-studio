"""Run from repository root. Optional CHROMIUM_EXECUTABLE selects an installed Chromium."""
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
    def log_message(self, *args):
        pass

server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory='dist'))
threading.Thread(target=server.serve_forever, daemon=True).start()
fixture = subprocess.check_output(['node','-e',"""
const A=require('./dist/audio-analysis.js');
const events=Array.from({length:16},(_,i)=>({start:i*.5,end:i*.5+.375,midi:33,confidence:.99}));
const score=A.compose({events,duration:8,bpm:120,firstDownbeat:0,meter:[4,4],stringCount:4},{title:'Clock fixture',bpm:120,firstDownbeat:0});
for(const note of score.measures[2].notes.advanced)if(note.type==='note')note.reviewReason='pitch_disagreement';
process.stdout.write('window.BASS_SCORE='+JSON.stringify(score));
"""],text=True)

with sync_playwright() as pw, tempfile.TemporaryDirectory() as tmp:
    browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'),ignore_default_args=['--mute-audio'])
    page=browser.new_page(viewport={'width':390,'height':820},reduced_motion='reduce')
    # Observe the real app-owned audio context and element without changing clocks.
    page.add_init_script("""const hook=AudioContext.prototype.createMediaElementSource;
    AudioContext.prototype.createMediaElementSource=function(el){
      window.clockContext=this;window.clockMedia=el;return hook.call(this,el);
    };""")
    page.route('**/score-data.js*',lambda r:r.fulfill(body=fixture,content_type='application/javascript'))
    page.route('**/scores/**',lambda r:r.abort())
    page.goto(f'http://127.0.0.1:{server.server_port}/#synthetic')
    length=8
    rate=22050
    path=pathlib.Path(tmp)/'clock.wav'
    with wave.open(str(path),'wb') as out:
        out.setparams((1,2,rate,0,'NONE','not compressed'))
        out.writeframes(b''.join(struct.pack('<h',int(9000*math.sin(2*math.pi*55*i/rate))) for i in range(rate*length)))
    page.locator('#localAudioInput').set_input_files(str(path))
    page.wait_for_function("BassPractice.getState().source==='local'")
    page.locator('button[data-level=advanced]').click()
    page.evaluate("""()=>{for(const id of ['countInToggle','autoScrollToggle']){
        const box=document.getElementById(id);if(box.checked)box.click();
    }BassPractice.setLoopRange({startBar:3,endBar:4,enabled:true,seekToStart:true});}""")
    page.locator('#playBtn').click()
    page.wait_for_function("clockContext.state==='running' && !clockMedia.paused && BassPractice.getState().pos>4.15")
    page.evaluate("""()=>{window.samples=[];window.clockTimer=setInterval(()=>{
      const s=BassPractice.getState();samples.push({t:performance.now()/1000,ctx:clockContext.currentTime,
        pos:s.pos,media:clockMedia.currentTime,on:s.playing,a:s.loopStart,b:s.loopEnd,loop:s.loop,rate:clockMedia.playbackRate});
    },30)}""")
    page.locator('#publicReviewPriority summary').click()
    page.locator('#publicReviewBars button').first.press('Enter')
    page.locator('#reviewSource').select_option('solo')
    page.locator('#publicReviewAligned').check()
    page.locator('#publicReviewCheck').click()
    page.wait_for_function("document.querySelector('#publicReviewResult').textContent.includes('후보')")
    page.locator('#barReview summary').click()
    run=page.locator('#barReviewRun')
    run.focus()
    scroll=page.evaluate('scrollY')
    run.press('Enter')
    page.wait_for_function("document.querySelector('#publicReviewResult').textContent.includes('검사 완료')")
    assert abs(page.evaluate('scrollY')-scroll)<=2
    # Cancel a pending worker deterministically; playback clocks remain native.
    worker=pathlib.Path('dist/review-range-worker.js').read_text()
    page.route('**/review-range-worker.js*',lambda r:r.fulfill(content_type='application/javascript',body=worker+';const original=self.onmessage;self.onmessage=e=>setTimeout(()=>original(e),450);'))
    run.click()
    page.locator('#barReviewCancel').click()
    page.wait_for_timeout(550)
    assert page.locator('#barReviewRows li').count()==0
    page.evaluate("""()=>{for(const [id,v] of [['barSongVolume',35],['barGuideVolume',75],['tempoRange',90]]){
      const el=document.getElementById(id);el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));
    }}""")
    page.wait_for_function("BassPractice.getState().tempo===90 && clockMedia.playbackRate===.75")
    page.wait_for_timeout(11000)
    rows=page.evaluate('()=>{clearInterval(clockTimer);return samples}')
    wraps=sum(b['pos']<a['pos']-2 for a,b in zip(rows,rows[1:]))
    print(browser.version,'clock seconds',round(rows[-1]['ctx']-rows[0]['ctx'],2),'wraps',wraps,'last',rows[-1],flush=True)
    assert all(s['on'] and s['loop'] and (s['a'],s['b'])==(3,4) for s in rows)
    assert wraps>=2 and all(3.95<=s['pos']<=8.05 for s in rows)
    # Compare drift over uninterrupted intervals; exclude the expected wrap.
    for a,b in zip(rows,rows[1:]):
        dt=b['ctx']-a['ctx']
        moved=b['pos']-a['pos']
        if moved < -2:
            moved+=4  # the loop spans four source seconds
        if a['rate']==b['rate']:
            assert abs(moved-dt*a['rate'])<.20
    assert rows[-1]['ctx']-rows[0]['ctx']>6
    assert max(abs((r['pos']-r['media']+2)%4-2) for r in rows)<.20
    assert page.evaluate('()=>{const s=BassPractice.getState();return s.songVolume===35&&s.guideVolume===75}')
    page.evaluate("BassPractice.setLoopRange({startBar:3,endBar:4,enabled:false})")
    page.wait_for_function("!BassPractice.getState().playing",timeout=10000)
    print('loop off: natural end passed',flush=True)
    short=path.with_name('short.wav')
    with wave.open(str(path),'rb') as src, wave.open(str(short),'wb') as out:
        out.setparams(src.getparams())
        out.writeframes(src.readframes(int(rate*7.6)))
    page.locator('#localAudioInput').set_input_files(str(short))
    page.wait_for_function("BassPractice.getAudioFile()?.name==='short.wav' && clockMedia.duration<7.7")
    page.evaluate("BassPractice.setLoopRange({startBar:3,endBar:4,enabled:true,seekToStart:true})")
    page.locator('#playBtn').click()
    page.wait_for_function("BassPractice.getState().playing && clockMedia.currentTime>4.1")
    page.wait_for_function("!BassPractice.getState().playing && clockMedia.ended",timeout=10000)
    print('file ending 400 ms before requested loop end stopped normally',flush=True)
    browser.close()
server.shutdown()
