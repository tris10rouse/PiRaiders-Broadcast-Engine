'use strict';
// The Library page's list: every media kept on this PC, each once, with its pictures for a
// test play in the browser. It only reads the private copies and touches no output.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {readExchangeManifest,readExchangePicture}=require('./exchange-snapshot.cjs');
const {canonicalExchangeJSON:canonical}=require('./exchange-fingerprints.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SCAN_LIMIT=4096,ROWS=400;
function createMediaLibrary({cacheRoot,binding}){
  // A copy never changes once it is here, so each manifest is read once.
  const copies=new Map();
  let shown=new Map(),places=new Map(),reading=null;
  async function scan(){
    let names;try{names=(await fs.readdir(cacheRoot)).filter(name=>UUID.test(name)).sort().slice(0,SCAN_LIMIT);}
    catch(error){if(error?.code!=='ENOENT')throw error;names=[];}
    const here=new Set(names);
    for(const name of copies.keys())if(!here.has(name))copies.delete(name);
    for(const name of names)if(!copies.has(name)){
      const folder=path.join(cacheRoot,name);
      try{const prepared=await readExchangeManifest(folder);copies.set(name,{prepared,at:(await fs.stat(folder)).mtimeMs});}
      catch{/* not a copy this PC could play: read again next time */}
    }
    return copies;
  }
  const own=({prepared:{manifest:{source}}})=>source.feedId===binding.feedId&&source.epoch===binding.epoch;
  // Every copy on this PC, also an older version of a button's pictures and one of an earlier feed: [folder name, what it is].
  async function everything(){return[...await scan()].map(([name,{prepared}])=>({name,prepared,own:own({prepared})}));}
  // One copy per button: the version the Scheduler last sent, else the last one that arrived.
  function current(all,newestOf){
    const kept=new Map();
    for(const copy of all){
      const {identityTuple,playbackFingerprint}=copy.prepared.manifest.source,key=canonical(identityTuple),before=kept.get(key);
      const wanted=playbackFingerprint===newestOf(identityTuple);
      if(!before||wanted&&!before.wanted||wanted===before.wanted&&copy.at>before.at)kept.set(key,{...copy,wanted});
    }
    return[...kept.values()];
  }
  function rows(all,gamesOf,nameOf){
    const found=new Map();places=new Map();
    for(const {prepared} of all){
      const tuple=prepared.manifest.source.identityTuple,games=gamesOf(tuple),name=nameOf(tuple);
      // The same name with the same pictures is one media, however many games use it.
      const id='media-'+crypto.createHash('sha256').update(canonical([name,prepared.deck.slides.map(slide=>slide.src)])).digest('hex').slice(0,40);
      const row=found.get(id)||{id,name,prepared,games:new Set(),known:true};
      places.set(canonical(tuple),row);
      if(games)for(const game of games)row.games.add(game);else row.known=false;
      found.set(id,row);
    }
    return[...found.values()].sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true})||(a.id<b.id?-1:1));
  }
  // `gamesOf(tuple)` is a Set of game ids, or null when it cannot be known now; `nameOf` is
  // the button's name as the Scheduler shows it.
  function list({gamesOf,newestOf,nameOf}){
    if(!reading)reading=scan().then(all=>rows(current([...all.values()].filter(own),newestOf),gamesOf,nameOf)).then(all=>{
      shown=new Map(all.map(row=>[row.id,row.prepared]));
      return Object.freeze({media:Object.freeze(all.slice(0,ROWS).map(row=>Object.freeze({id:row.id,name:row.name,pictures:row.prepared.deck.slides.length,games:row.known?row.games.size:null}))),more:Math.max(0,all.length-ROWS)});
    }).finally(()=>{reading=null;});
    return reading;
  }
  // Only what the last list showed can be asked for.
  async function picture(id,index){
    const prepared=shown.get(id);
    if(!prepared)throw Object.assign(Error('LIBRARY_MISSING'),{code:'LIBRARY_MISSING'});
    return readExchangePicture(prepared,index);
  }
  // Where one button's pictures are in the last list, or null.
  function find(tuple){const row=places.get(canonical(tuple));return row?{id:row.id,pictures:row.prepared.deck.slides.length}:null;}
  return Object.freeze({list,picture,find,everything});
}
module.exports={createMediaLibrary};
