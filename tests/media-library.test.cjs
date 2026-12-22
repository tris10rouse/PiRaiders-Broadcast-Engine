'use strict';
// The Library's list and its pictures, on temporary copies made by the real stager. Every name is synthetic.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {fixture,source,seal,image,copy}=require('./exchange-provider-fixtures.cjs');
const {stageExchangeSnapshot}=require('../scripts/lib/exchange-snapshot.cjs');
const {createMediaLibrary}=require('../scripts/lib/media-library.cjs');

const PICTURES=[image('png',10),image('jpeg',200)];
function media(label,{blobs=PICTURES,event}={}){const m=source(blobs,blobs.map((_,index)=>index));m.identityTuple[4]=m.button.normalizedLabel=label.toLowerCase();m.button.displayLabel=label;if(event)m.identityTuple[1]=m.event.eventKey=event;return seal(m);}
async function stage(f,m,blobs=PICTURES){
  for(const[index,asset]of m.assets.entries())await f.write(asset.deliveryPath,blobs[index]);
  return stageExchangeSnapshot({sourceRoot:f.config.sourceRoot,cacheDir:f.config.cacheDir,manifest:copy(m)});
}
const none={gamesOf:()=>new Set(),newestOf:()=>null,nameOf:tuple=>tuple[4][0].toUpperCase()+tuple[4].slice(1)};

test('one line for each media: the same pictures under one name count every game, and names sort as people read them',async t=>{
  const f=await fixture(t),library=createMediaLibrary({cacheRoot:f.config.cacheDir,binding:f.config.binding});
  assert.deepEqual(await library.list(none),{media:[],more:0},'no copy folder yet');
  const a=media('Sponsor loop 10',{event:'EV-A'}),b=media('Sponsor loop 10',{event:'EV-B'}),c=media('Sponsor loop 2',{event:'EV-A'});
  for(const m of [a,b,c])await stage(f,m);
  const games={'EV-A':new Set(['game-one']),'EV-B':new Set(['game-two'])};
  const {media:rows}=await library.list({...none,gamesOf:tuple=>games[tuple[1]]});
  assert.deepEqual(rows.map(({name,pictures,games})=>({name,pictures,games})),[{name:'Sponsor loop 2',pictures:2,games:1},{name:'Sponsor loop 10',pictures:2,games:2}]);
  assert.deepEqual(Object.keys(rows[0]).sort(),['games','id','name','pictures'],'no path, key or label the page has no use for');
  assert.equal((await library.list({...none,gamesOf:()=>null})).media[0].games,null,'not known is not none');
});

test('a button shows the version the Scheduler last sent, and until that is here the last one that arrived',async t=>{
  const f=await fixture(t),library=createMediaLibrary({cacheRoot:f.config.cacheDir,binding:f.config.binding});
  const old=media('Starting lineup'),later=[image('png',90)],next=media('Starting lineup',{blobs:later});
  const first=await stage(f,old),second=await stage(f,next,later);
  await fs.utimes(first.snapshotDir,new Date(1000),new Date(1000));
  const shown=async newest=>(await library.list({...none,newestOf:()=>newest})).media.map(row=>row.pictures);
  assert.deepEqual(await shown(old.playbackFingerprint),[2]);
  assert.deepEqual(await shown(next.playbackFingerprint),[1]);
  assert.deepEqual(await shown('f'.repeat(64)),[1],'the last one that arrived');
  await fs.rm(second.snapshotDir,{recursive:true});assert.deepEqual(await shown(null),[2],'a copy removed by hand goes');
});

test('another feed and a folder that is no good copy are left out',async t=>{
  const f=await fixture(t),good=await stage(f,media('Good')),bad=await stage(f,media('Bad'));
  await fs.writeFile(path.join(bad.snapshotDir,'manifest.json'),'{}');await fs.mkdir(path.join(f.config.cacheDir,'.pending-x'));
  assert.deepEqual((await createMediaLibrary({cacheRoot:f.config.cacheDir,binding:f.config.binding}).list(none)).media.map(row=>row.name),['Good']);
  assert.deepEqual((await createMediaLibrary({cacheRoot:f.config.cacheDir,binding:{...f.config.binding,epoch:2}}).list(none)).media,[]);assert.ok(good);
});

test('a picture is served as it was checked; a changed file, a number past the end and media not listed are refused',async t=>{
  const f=await fixture(t),library=createMediaLibrary({cacheRoot:f.config.cacheDir,binding:f.config.binding}),kept=await stage(f,media('Good'));
  const [row]=(await library.list(none)).media,first=await library.picture(row.id,0),second=await library.picture(row.id,1);
  assert.deepEqual([first.type,second.type],['image/png','image/jpeg']);assert.deepEqual([first.bytes,second.bytes],PICTURES);
  await assert.rejects(library.picture(row.id,2),{code:'INVALID_OPTIONS'});await assert.rejects(library.picture('media-'+'0'.repeat(40),0),{code:'LIBRARY_MISSING'});
  const file=path.join(kept.snapshotDir,...kept.deck.slides[0].src.split('/')),bytes=await fs.readFile(file);bytes[bytes.length-1]^=1;await fs.writeFile(file,bytes);
  await assert.rejects(library.picture(row.id,0),{code:'CACHE_CHANGED'});
});
