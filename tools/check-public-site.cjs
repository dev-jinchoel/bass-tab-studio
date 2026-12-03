'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..'),dist=path.join(root,'dist');
const html=fs.readFileSync(path.join(dist,'index.html'),'utf8');
const checks=[];
const ids=Array.from(html.matchAll(/\bid="([^"]+)"/g),m=>m[1]);
assert.equal(new Set(ids).size,ids.length,'DOM IDs must be unique');
for(const id of ['savedTabSelect','loadSavedTabBtn','saveTabBtn','saveTabCopyBtn','generatorStrings','generatorPlayStyle','generatorHandSpan','physicalGuide','showFingeringToggle','youtubeSourceBtn','fileSourceBtn','youtubeCapturePanel','youtubeCaptureConnect','youtubeCaptureStart','youtubeCaptureFinish','youtubeFullBtn','youtubePartialBtn','youtubeRangeStart','youtubeRangeEnd','youtubeCaptureProgress','barSongVolume','barGuideVolume','barClickVolume','scorePendingNotice'])assert.ok(ids.includes(id),`Missing public feature control: ${id}`);
for(const id of ['youtubeAcquisitionChoice','youtubeAutomaticBtn','youtubeTabBtn','youtubeServiceStatus','youtubeSourceHeading','youtubeSourceDescription','youtubeSourceMeta'])assert.ok(ids.includes(id),`Missing link service control: ${id}`);
checks.push('Saved-score, instrument, and physical-guidance controls have unique IDs.');
for(const match of html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/g)){
  const url=match[1];if(/^(?:https?:|data:)/.test(url))continue;
  assert.ok(url.startsWith('./'),`Asset must work beneath a GitHub project path: ${url}`);
  assert.ok(fs.existsSync(path.join(dist,url.split('?')[0])),`Missing asset: ${url}`);
}
const scripts=Array.from(html.matchAll(/<script\b[^>]*src="\.\/([^?"]+)/g),m=>m[1]);
for(const required of ['bass-instruments.js','tab-library.js','audio-analysis.js','generator.js','app.js','full-score.js','tab-audio-capture.js','youtube-source.js'])assert.ok(scripts.includes(required),`Missing script ${required}`);
for(const required of ['service-config.js','link-audio-source.js'])assert.ok(scripts.includes(required),`Missing link service asset ${required}`);
for(const required of ['practice-tools.js','collection-tools.js','workspace-ui.js'])assert.ok(scripts.includes(required),`Missing practice workspace asset ${required}`);
assert.ok(scripts.indexOf('service-config.js')<scripts.indexOf('link-audio-source.js'));
assert.ok(scripts.indexOf('link-audio-source.js')<scripts.indexOf('generator.js'));
assert.ok(scripts.indexOf('bass-instruments.js')<scripts.indexOf('app.js'));
assert.ok(scripts.indexOf('tab-library.js')<scripts.indexOf('generator.js'));
assert.ok(scripts.indexOf('app.js')<scripts.indexOf('practice-tools.js'));
assert.ok(scripts.indexOf('generator.js')<scripts.indexOf('collection-tools.js'));
assert.ok(scripts.indexOf('collection-tools.js')<scripts.indexOf('workspace-ui.js'));
for(const id of ['studioTabs','studioTabPractice','studioTabCreate','studioTabLibrary','practiceView','songBuilder','savedTabs','practiceTools','collectionTools','editorTools','currentScoreLabel','workspaceActivity','mixerDisclosure'])assert.ok(ids.includes(id),`Missing workspace control: ${id}`);
checks.push('Every referenced asset exists and resolves beneath a GitHub Pages project URL.');
for(const name of ['audio-analysis-worker.js','audio-analysis.js','generator.js']){
  const source=fs.readFileSync(path.join(dist,name),'utf8');
  assert.ok(!/(?:importScripts\(|new\s+Worker\()\s*['"]\//.test(source),`Root-relative worker dependency in ${name}`);
}
assert.ok(fs.existsSync(path.join(dist,'.nojekyll')));
checks.push('Worker dependencies remain relative and static files include the no-Jekyll marker.');
const workflow=fs.readFileSync(path.join(root,'.github/workflows/pages.yml'),'utf8');
assert.match(workflow,/path:\s*dist/);
assert.match(workflow,/pages:\s*write/);
assert.match(workflow,/id-token:\s*write/);
for(const match of workflow.matchAll(/node\s+(tools\/[^\s]+\.cjs)/g))assert.ok(fs.existsSync(path.join(root,match[1])),`Missing CI check ${match[1]}`);
checks.push('GitHub Pages workflow validates the source before publishing only dist.');
for(const name of fs.readdirSync(dist))assert.ok(!name.startsWith('_qa-'),'Test fixture must not be published: '+name);
for(const name of fs.readdirSync(dist))assert.ok(!/\.(?:mp3|wav|m4a|flac|env|zip|tar|gz)$/i.test(name),`Unexpected recording or private artifact in public assets: ${name}`);
checks.push('Public assets contain no bundled recording, environment file, or source archive.');
console.log(JSON.stringify({passed:checks.length,checks},null,2));
