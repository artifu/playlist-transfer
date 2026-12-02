import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { normalizeSpotifyInput, SpotifyInputError } from '../apps/web/public/spotify-input.js';

const source = (await readFile(new URL('../apps/web/public/app.js', import.meta.url), 'utf8')).replace(/^import .*\n/, '');
const link = 'https://open.spotify.com/playlist/0h8JNovqXS97ygva27IHfi';
const preview = {playlist:{name:'Weekend favorites'},tracks:[{name:'Dreams',artists:['Artist']}]};
const analysis = {...preview, transferId:'fixture',summary:{confidentMatchCount:1,needsReviewCount:0,unmatchedCount:0},items:[{index:1,source:preview.tracks[0],status:'matched',confidence:1}]};
function setup({connected=false,privateLink=false}={}) {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {value:id==='#analysis-limit'?'500':'',hidden:false,disabled:false,innerHTML:'',textContent:'',style:{},classList:{toggle(){},remove(){}},listeners:{},setAttribute(){},addEventListener(type,fn){this.listeners[type]=fn},focus(){this.focused=true},blur(){this.focused=false},scrollIntoView(){this.revealed=true},append(){},insertBefore(){},querySelector(){return {before(){}}}});
    return elements.get(id);
  }
  const calls=[];let authCalls=0;
  const storage={getItem(){return null},setItem(){},removeItem(){}};
  const window={location:{pathname:'/',host:'localhost'},localStorage:storage,sessionStorage:storage,crypto:{randomUUID:()=> 'fixture'},setTimeout:()=>0,clearTimeout(){},setInterval:()=>0,clearInterval(){},MusicKit:{}};
  const context=vm.createContext({window,document:{querySelector:element},navigator:{},normalizeSpotifyInput,SpotifyInputError,Headers,performance,console:{error(){},warn(){}},requestAnimationFrame:fn=>fn(),setTimeout:fn=>fn(),MusicKit:{configure:async()=>{},getInstance:()=>({authorize:async()=>{authCalls++;throw Error('Cancelled')}})},fetch:async(path,options)=>{calls.push(path);let data={};let ok=true;
    if(path.includes('public-playlist-preview')){data=privateLink?{message:'Playlist private or unavailable'}:preview;ok=!privateLink;}
    else if(path.includes('/session'))data={hasDeveloperToken:true,hasUserToken:connected,developerToken:'fixture'};
    else if(path.includes('analyze-public-job')||path.includes('create-job'))data={id:'fixture'};
    else if(path.includes('/api/jobs/'))data={status:'complete',result:analysis};
    return {ok,status:ok?200:404,json:async()=>data};
  }});
  vm.runInContext(source, context);
  return {element,calls,authCalls:()=>authCalls,run:code=>vm.runInContext(code,context)};
}
test('typing/pasting does not submit; submit dismisses keyboard, reveals preview and only Match',async()=>{
  const h=setup();const input=h.element('#playlist-input');input.value=link;input.focus();
  input.listeners.input({inputType:'insertFromPaste'});
  assert.equal(h.calls.filter(p=>p.includes('preview')).length,0);
  let prevented=false;h.element('#transfer-form').listeners.submit({preventDefault(){prevented=true}});
  assert.match(h.element('#results').innerHTML,/Reading the Spotify link/);
  await new Promise(setImmediate);
  assert.equal(prevented,true);assert.equal(input.focused,false);
  assert.match(h.element('#results').innerHTML,/Weekend favorites/);
  assert.match(h.element('#results').innerHTML,/Dreams/);
  assert.equal(h.element('#results').revealed,true);
  assert.equal(h.element('#create-button').hidden,true);
  assert.equal(h.element('#analyze-button').hidden,false);
  assert.equal(h.element('#apple-card').hidden,true);
  assert.equal(h.authCalls(),0);
});
test('invalid and private links preserve the text and give recovery beside the field',async()=>{
  for(const [value,privateLink] of [['bad link',false],[link + '?si=shared',true]]){
    const h=setup({privateLink});h.element('#playlist-input').value=value;
    await h.run('previewPlaylist()');
    assert.equal(h.element('#playlist-input').value,value);
    assert.ok(h.element('#input-feedback').textContent.length>0);
    assert.equal(h.element('#input-feedback').hidden,false);
    assert.equal(h.element('#preview-button').disabled,false);
    assert.equal(h.authCalls(),0);
  }
});
test('matching reveals review and Create without authorization; cancellation preserves review and retry',async()=>{
  const h=setup();h.element('#playlist-input').value=link;
  await h.run('previewPlaylist()');await h.run('analyzeMatches()');
  assert.equal(h.element('#create-button').hidden,false);
  assert.equal(h.element('#analyze-button').hidden,true);
  assert.equal(h.authCalls(),0);
  await h.run('createPlaylist()');
  assert.equal(h.authCalls(),1);
  assert.match(h.element('#results').innerHTML,/1 matches ready/);
  assert.equal(h.element('#create-button').disabled,false);
  assert.equal(h.element('#playlist-input').value,link);
  await h.run('createPlaylist()');assert.equal(h.authCalls(),2);
});
test('already connected create skips authorization',async()=>{
  const h=setup({connected:true});h.element('#playlist-input').value=link;
  await h.run('previewPlaylist()');await h.run('analyzeMatches()');await h.run('createPlaylist()');
  assert.equal(h.authCalls(),0);
  assert.ok(h.calls.some(path=>path.includes('/create-job')));
  assert.match(h.element('#results').innerHTML,/Transfer complete/);
});
