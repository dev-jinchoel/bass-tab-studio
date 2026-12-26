"""Synthetic first/last bar edits in isolated browser contexts. Run from repo root."""
import json, os, pathlib, subprocess, tempfile, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright, TimeoutError as PlaybackTimeout

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass

server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory='dist'))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}'
with sync_playwright() as pw,tempfile.TemporaryDirectory() as tmp:
    browser=pw.chromium.launch(executable_path=os.environ['CHROMIUM_EXECUTABLE']) if os.getenv('CHROMIUM_EXECUTABLE') else pw.firefox.launch()
    playback_failures=[]
    for width,strings in [(320,4),(390,5),(1280,6)]:
        fixture=subprocess.check_output(['node','-e',"""
const A=require('./dist/audio-analysis.js'), strings=Number(process.argv[1]);
const s=A.compose({duration:4,events:[{start:1.5,end:2.5,midi:33,confidence:.99}]},{bpm:120,firstDownbeat:0,stringCount:strings,title:'Rest edit fixture',rhythmGrid:strings===5?'triplet':'straight'});
process.stdout.write(JSON.stringify(s));""",str(strings)],text=True)
        def new_page():
            p=browser.new_page(viewport={'width':width,'height':820})
            p.route('**/score-data.js*',lambda r:r.fulfill(body='window.BASS_SCORE='+fixture,content_type='application/javascript'))
            p.route('**/scores/**',lambda r:r.abort())
            p.goto(url)
            return p
        def load(p,blob):
            p.locator('#projectImportInput').set_input_files(dict(name='test.json',mimeType='application/json',buffer=blob))
            p.wait_for_function("!document.querySelector('#noteEditor').hidden && !BassGenerator.getActivityState().active")
            p.goto(url+'/#noteEditor')
            p.locator('#noteEditor').evaluate('e=>e.open=true')
        p=new_page()
        load(p,json.dumps(dict(format='bass-practice-project',version=1,score=json.loads(fixture))).encode())
        p.locator('#editorLevel').select_option('advanced')
        get=lambda:p.evaluate('BassPractice.getScore()')
        original=get()
        assert any(n.get('tieToNext') for n in original['measures'][0]['notes']['advanced'])
        for bar,edge in [('1','start'),('2','end')]:
            p.locator('#editorBar').select_option(bar)
            row=p.locator('#editorNotes tr').filter(has=p.locator(f'option[value="insert-{edge}"]')).first
            row.locator('[data-edit-type]').select_option('insert-'+edge)
            row.locator('[data-edit-string]').select_option('0')
            row.locator('[data-edit-fret]').fill('25')
            p.locator('#saveMeasureBtn').click()
            assert '0–24' in p.locator('#editorStatus').inner_text()
            row.locator('[data-edit-fret]').fill('0' if edge=='start' else '24')
            p.locator('#saveMeasureBtn').click()
            p.wait_for_function("document.querySelector('#editorStatus').textContent.includes('적용했어요') && !BassGenerator.getActivityState().active")
        edited=get()
        for m,old in zip(edited['measures'],original['measures']):
            a=m['notes']['advanced']
            assert abs(sum(n['duration'] for n in a)-4)<1e-6
            assert all(m['notes'][key]==old['notes'][key] for key in ['beginner','intermediate'])
            assert [n for n in a if n.get('tieToNext') or n.get('tieFromPrevious')]==[n for n in old['notes']['advanced'] if n.get('tieToNext') or n.get('tieFromPrevious')]
            manual=next(n for n in a if n.get('edited') and n['type']=='note')
            assert abs(manual['duration']-(1/3 if strings==5 else .25))<1e-6
            assert manual['midi']==edited['tuning'][0]+manual['fret']
        exported=p.evaluate('BassTabLibrary.exportAll()')
        assert any(r['score']['measures']==edited['measures'] and r.get('beforeManualEdit',{}).get('measures')==original['measures'] for r in exported['projects'])
        assert edited['bpm']==120
        for _ in range(2):p.locator('#undoMeasureBtn').click()
        assert get()['measures']==original['measures']
        for _ in range(2):p.locator('#redoMeasureBtn').click()
        assert get()['measures']==edited['measures']
        with p.expect_download() as d:p.locator('#exportPreEdit').click()
        baseline=json.loads(pathlib.Path(d.value.path()).read_text())
        assert baseline['score']['measures']==original['measures']
        p.locator('#studioTabCreate').click()
        with p.expect_download() as d:p.locator('#exportProjectBtn').click()
        backup=pathlib.Path(d.value.path()).read_bytes()
        fresh=new_page();load(fresh,backup)
        assert fresh.evaluate('BassPractice.getScore().measures')==edited['measures']
        assert fresh.locator('#exportPreEdit').is_visible()
        fresh.locator('#playBtn').click()
        try:
            fresh.wait_for_function('BassPractice.getState().playing && BassPractice.getState().pos>.12',timeout=4000)
        except PlaybackTimeout:
            playback_failures.append(width)
        print(width, 'playback clock', 'unverified' if width in playback_failures else 'advanced')
        fresh.close();p.close()
        print(width,strings,'edit, undo/redo, triplet or straight, tie and restore passed',flush=True)
    browser.close()
    assert not playback_failures, f"Playback clock unverified at widths {playback_failures}"
server.shutdown()
