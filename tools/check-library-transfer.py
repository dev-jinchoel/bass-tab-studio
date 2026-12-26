"""Run from the repo root. All contexts are disposable and all notes synthetic."""
import copy
import io
import math
import struct
import wave
import json
import pathlib
import subprocess
import tempfile
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from playwright.sync_api import sync_playwright

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory='dist'))
threading.Thread(target=server.serve_forever, daemon=True).start()
url = f'http://127.0.0.1:{server.server_port}'
fixture = subprocess.check_output(['node','-e',"""
const A=require('./dist/audio-analysis.js'),rate=22050;
const samples=Float32Array.from({length:rate*5},(_,i)=>i/rate>.25 && (i/rate-.25)%1<.35?.32*Math.sin(2*Math.PI*55*i/rate):0);
const score=A.compose(A.analyze(samples,rate,{mode:'bass'}),{title:'Synthetic transfer',bpm:120,firstDownbeat:.25});
process.stdout.write('window.BASS_SCORE='+JSON.stringify(score));
"""],text=True)
with sync_playwright() as pw, tempfile.TemporaryDirectory() as tmp:
    browser = pw.chromium.launch(executable_path=os.environ['CHROMIUM_EXECUTABLE']) if os.getenv('CHROMIUM_EXECUTABLE') else pw.firefox.launch()
    def open_page():
        page = browser.new_context(viewport={'width':390,'height':820}).new_page()
        page.route('**/score-data.js*',lambda r:r.fulfill(body=fixture,content_type='application/javascript'))
        page.route('**/scores/**',lambda r:r.abort())
        page.goto(url)
        page.wait_for_function('window.BassPractice && window.BassTabLibrary')
        return page
    source = open_page()
    source.evaluate("BassPractice.setLoopRange({startBar:1,endBar:2,enabled:true})")
    source.locator('#markLoop').click()
    assert source.locator('#myLoops button').count()==2
    tone=io.BytesIO()
    with wave.open(tone,'wb') as out:
        out.setparams((1,2,8000,0,'NONE','not compressed'))
        out.writeframes(b''.join(struct.pack('<h',int(7000*math.sin(2*math.pi*55*i/8000))) for i in range(8000)))
    source.evaluate("""async bytes=>{
      const score=BassPractice.getScore(), playback=BassPractice.getPlaybackSettings();
      playback.offsets={local:.35,youtube:-.2};
      const base={format:'bass-practice-project',version:1,score,playback,sourceName:'test.wav',
        audioFile:new File([Uint8Array.from(bytes)],'test.wav',{type:'audio/wav'})};
      await BassTabLibrary.save({...base,name:'Visible fixture'},{saveAudio:true});
      const hidden=await BassTabLibrary.save({...base,name:'Hidden fixture'});
      await BassTabLibrary.trash(hidden.id);
    }""",list(tone.getvalue()))
    sibling=source.context.new_page()
    sibling.goto(url+'/session.css')
    assert sibling.evaluate("Object.keys(localStorage).some(k=>k.startsWith('bassroom.loops.1.'))")
    sibling.close()
    rows=source.evaluate('BassTabLibrary.list({includeTrash:true})')
    audio_size=source.evaluate("async()=>{const [r]=await BassTabLibrary.list();return (await BassTabLibrary.get(r.id)).audioFile.size}")
    assert audio_size==len(tone.getvalue())
    assert len(rows)==2 and sum(bool(r['trashedAt']) for r in rows)==1
    source.locator('#studioTabLibrary').click()
    source.locator('.library-backup summary').click()
    with source.expect_download() as event:
        source.locator('#exportLibraryBtn').click()
    archive=pathlib.Path(tmp)/'library.json'
    event.value.save_as(str(archive))
    obj=json.loads(archive.read_text())
    assert len(obj['projects'])==1
    record=obj['projects'][0]
    assert record['name']=='Visible fixture' and record['sourceName']=='test.wav'
    assert record['playback']['offsets']=={'local':.35,'youtube':-.2}
    assert 'audioFile' not in record and 'id' not in record
    hidden=next(r for r in rows if r['trashedAt'])
    recovered=source.evaluate("async id=>{await BassTabLibrary.restore(id);return (await BassTabLibrary.exportAll()).projects.length}",hidden['id'])
    assert recovered==2
    # The second record has a different edited note and independent loop.
    second=source.evaluate("async id=>await BassTabLibrary.get(id)",hidden['id'])
    second['score']['title']='Second synthetic transfer'
    note=next(n for n in second['score']['measures'][0]['notes']['advanced'] if n['type']=='note')
    note['edited']=True
    second['savedLoops']=[{'a':2,'b':2}]
    source.evaluate("async p=>await BassTabLibrary.save(p,{id:p.id})",second)
    with source.expect_download() as event:source.locator('#exportLibraryBtn').click()
    event.value.save_as(str(archive))
    snapshot=json.loads(archive.read_text())
    originals={p['name']:p for p in snapshot['projects']}
    assert originals['Visible fixture']['savedLoops']==[{'a':1,'b':2}]
    assert originals['Hidden fixture']['savedLoops']==[{'a':2,'b':2}]
    dest=open_page()
    dest.locator('#studioTabLibrary').click()
    dest.locator('.library-backup summary').click()
    for count in [2,4]:
        dest.locator('#importLibraryInput').set_input_files(str(archive))
        dest.wait_for_function('async n=>(await BassTabLibrary.list()).length===n',arg=count)
        dest.wait_for_function("!document.querySelector('#importLibraryInput').disabled")
    rows=dest.evaluate('BassTabLibrary.list({includeTrash:true})')
    assert len({r['id'] for r in rows})==4 and all(not r['hasAudio'] for r in rows)
    for row in rows:
        record=originals[row['name']]
        dest.evaluate('(id)=>BassGenerator.openSaved(id)',row['id'])
        assert dest.evaluate('BassPractice.getPlaybackSettings().offsets')==record['playback']['offsets']
        assert dest.evaluate('BassPractice.getAudioFile()===null')
        assert dest.evaluate('BassPractice.getScore().measures')==dest.evaluate('s=>BassPractice.validateScore(s).measures',record['score'])
        label='1–2마디' if row['name']=='Visible fixture' else '2마디'
        assert dest.locator('#myLoops button').first.inner_text()==label
    dest.locator('#myLoops button').last.click()
    roundtrip=dest.evaluate('BassTabLibrary.exportAll()')
    assert sum(p['savedLoops']==[] for p in roundtrip['projects'])==1
    assert source.evaluate('BassTabLibrary.exportAll()').get('projects')==snapshot['projects']
    dest.locator('#studioTabLibrary').click()
    old=dict(originals['Visible fixture'])
    old.pop('savedLoops')
    old['name']='연습 <guide> & 저음'
    def upload(projects):
        contents=json.dumps(dict(format='bass-tab-library',version=1,projects=projects)).encode()
        dest.locator('#importLibraryInput').set_input_files(dict(name='fixture.json',mimeType='application/json',buffer=contents))
    upload([old])
    dest.wait_for_function('async()=>(await BassTabLibrary.list()).length===5')
    awaited=dest.evaluate("BassTabLibrary.exportAll()")
    assert sum(not p['savedLoops'] for p in awaited['projects'])==2
    for invalid in [[{'a':0,'b':2}],[{'a':1,'b':999}],None,[{'a':1,'b':1}]*25]:
        upload([old,dict(old,savedLoops=invalid)])
        dest.wait_for_function("document.querySelector('#libraryStatus').textContent.includes('24개')")
        assert len(dest.evaluate('BassTabLibrary.list()'))==5
    assert dest.locator('#savedTabSelect option').filter(has_text='연습 <guide> & 저음').count()==1
    assert dest.locator('#savedTabSelect guide').count()==0
    malformed=copy.deepcopy(old)
    malformed['score']['measures'][0]['notes']['advanced'][0]['duration']=-1
    upload([old,malformed])
    dest.wait_for_function("document.querySelector('#libraryStatus').textContent.includes('리듬')")
    assert len(dest.evaluate('BassTabLibrary.list()'))==5
    for changes in [dict(tempo=241), dict(offsets={'local':31,'youtube':0})]:
        upload([old,dict(old,playback={**old['playback'],**changes})])
        dest.wait_for_function("!document.querySelector('#importLibraryInput').disabled")
        assert len(dest.evaluate('BassTabLibrary.list()'))==5, 'invalid playback committed'
        assert '재생 설정' in dest.locator('#libraryStatus').inner_text()
    upload([old]*101)
    dest.wait_for_function("document.querySelector('#libraryStatus').textContent.includes('백업을 선택')")
    # Enforce capacity with fewer than 101 input projects but five existing rows.
    upload([old]*96)
    dest.wait_for_function("document.querySelector('#libraryStatus').textContent.includes('100곡을 넘')")
    large=pathlib.Path(tmp)/'large.json'
    with large.open('wb') as f:f.truncate(32*1024*1024+1)
    dest.locator('#importLibraryInput').set_input_files(str(large))
    dest.wait_for_function("document.querySelector('#libraryStatus').textContent.includes('32 MB')")
    assert len(dest.evaluate('BassTabLibrary.list()'))==5
    # Reimport beside the source records, then change only a new copy.
    old_ids={r['id'] for r in source.evaluate('BassTabLibrary.list()')}
    source.locator('#importLibraryInput').set_input_files(str(archive))
    source.wait_for_function('async()=>(await BassTabLibrary.list()).length===4')
    copied=next(r for r in source.evaluate('BassTabLibrary.list()') if r['id'] not in old_ids)
    source.evaluate('(id)=>BassGenerator.openSaved(id)',copied['id'])
    source.locator('#myLoops button').last.click()
    source_rows=source.evaluate('BassTabLibrary.list()')
    for row in source_rows:
        source.evaluate('(id)=>BassGenerator.openSaved(id)',row['id'])
        expected_count=0 if row['id']==copied['id'] else 2
        assert source.locator('#myLoops button').count()==expected_count
    print('PASS v1 optional loops; edited scores and offsets; original and duplicate isolation; malformed batch rollback; count, capacity and size limits')
    browser.close()
server.shutdown()
