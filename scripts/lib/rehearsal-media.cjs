'use strict';
// The rehearsal that is always there: made-up media that comes with PiRaiders, to rehearse with no game, no
// Scheduler and no internet. It is in no list of games, so nothing turns it on by itself, and its own window is long
// over, so it can send only in a rehearsal's short time. ADR: docs/adr/game-outputs.md, "Rehearsal"
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {normalizePreparedEventProfile}=require('./prepared-event-profile.cjs');
const REHEARSAL_ID='piraiders-rehearsal',REHEARSAL_NAME='Rehearsal media';
const FOLDER=path.join('ASSETS','templates','piraiders','rehearsal');
// Drawn by scripts/make-rehearsal-media.cjs, one folder of pictures for each item.
const ITEMS=Object.freeze([
  {id:'rehearsal-sponsors',name:'Sponsor loop',output:1,pictures:3},
  {id:'rehearsal-starters',name:'Starting lineup',output:1,pictures:3},
  {id:'rehearsal-crowd',name:'Crowd prompts',output:2,pictures:2},
  {id:'rehearsal-halftime',name:'Halftime',output:2,pictures:1},
  {id:'rehearsal-welcome',name:'Welcome',output:3,pictures:1},
  {id:'rehearsal-final',name:'Final score',output:3,pictures:1}
].map(Object.freeze));
const LONG_OVER=Object.freeze({start:'2000-01-01T00:00:00Z',end:'2000-01-01T01:00:00Z',prewarmMinutes:0});
function deepFreeze(value){if(value&&typeof value==='object'){for(const item of Object.values(value))deepFreeze(item);Object.freeze(value);}return value;}

/** `machine` is the loaded machine file, `matchup` the real schools' graphics (rehearsal-matchup.cjs) or null. The parts below stand around the PC's own catalog, runtime factory and approvals. */
function createRehearsalMedia(machine,{matchup=null}={}){
  const source=path.join(machine.appRoot,FOLDER),cacheDir=path.join(machine.cacheRoot,REHEARSAL_ID),runtimeDir=path.join(machine.runtimeRoot,REHEARSAL_ID);
  const profileOf=item=>normalizePreparedEventProfile({schemaVersion:1,provider:'local-manual',eventId:REHEARSAL_ID,productionWindow:LONG_OVER,spx:machine.spx,
    caspar:{...machine.caspar,runtimeDir},media:{provider:'local-lexical-v1',sourceDir:path.join(source,item.id),cacheDir,startup:{mode:'source'}},
    presentation:machine.presentation,rossTalk:machine.rossTalk,output:machine.output});
  let cleared=null;
  // Copies an earlier run of the application left; nothing plays from them yet.
  const clear=()=>cleared??=fs.rm(cacheDir,{recursive:true,force:true}).catch(()=>{});
  async function read(){
    await clear();
    // Graphics that can't be read never hold back the pictures.
    const shown=matchup?await matchup.parts().catch(()=>[]):[];
    return deepFreeze({rehearsalOnly:true,descriptor:{eventId:REHEARSAL_ID,displayName:REHEARSAL_NAME},revision:createHash('sha256').update(JSON.stringify([ITEMS,shown.map(item=>item.graphic.deckId)])).digest('hex'),
      profile:profileOf(ITEMS[0]),lineup:ITEMS.map(item=>({id:item.id,output:item.output,profile:profileOf(item)})),...(shown.length?{graphics:shown.map(({id,output,graphic})=>({id,output,graphic}))}:{}),
      everything:[...ITEMS,...shown].map(({id,output,name})=>({id,output,name}))});
  }
  const own=value=>value?.eventId===REHEARSAL_ID&&value.provider==='local-manual';
  return Object.freeze({
    descriptor:Object.freeze({eventId:REHEARSAL_ID,displayName:REHEARSAL_NAME}),
    // Read by its id only. Never listed: the opener and the games' lists don't know it.
    catalog:base=>Object.freeze({...base,read:(id,...rest)=>id===REHEARSAL_ID?read():base.read(id,...rest),...(typeof base.names==='function'?{names:id=>id===REHEARSAL_ID?null:base.names(id)}:{})}),
    // Its pictures are in the application's folder, not in this PC's media folder, which may be in Drive and gone.
    runtimeFactory:(base,direct,readLogo)=>(profile,options)=>own(profile)?direct(profile,{...options,...(options?.graphics?.length&&readLogo?{readLogo}:{}),sourceRoot:source,privateRoots:[]}):base(profile,options),
    // There is nothing of the Scheduler's in it to approve.
    admission:({admitCandidate,refreshAdmission})=>({admitCandidate:value=>own(value.profile)||admitCandidate(value),refreshAdmission:value=>own(value.profile)||refreshAdmission(value)}),
    matchup,
    lineup:async id=>id!==REHEARSAL_ID?null:{name:REHEARSAL_NAME,date:null,items:[...ITEMS.map(item=>({id:item.id,name:item.name,output:item.output,media:null,pictures:item.pictures,state:'READY',code:null})),...(matchup?await matchup.lineup().catch(()=>[]):[])]}
  });
}
module.exports={createRehearsalMedia,REHEARSAL_ID,REHEARSAL_FOLDER:FOLDER,REHEARSAL_ITEMS:ITEMS};
