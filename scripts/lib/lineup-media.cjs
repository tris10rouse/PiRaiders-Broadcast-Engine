'use strict';
// Several buttons' verified snapshots as one deck, in order: one output's
// lineup. ADR: docs/adr/game-outputs.md
const {createHash}=require('node:crypto');
const path=require('node:path');
const {createSnapshotMediaHandler}=require('./snapshot-media-handler.cjs');
const MAX_PARTS=128,ROOT='/piraiders/media/';
function lineupId(ids){return 'lineup-'+createHash('sha256').update(JSON.stringify(ids)).digest('hex').slice(0,40);}
function snapshotPath(value){return typeof value==='string'&&path.isAbsolute(value);}
// One snapshot folder, or a lineup of two or more.
function snapshotPaths(value){return Array.isArray(value)?value.length>1&&value.length<=MAX_PARTS&&value.every(snapshotPath):snapshotPath(value);}
async function createLineupMediaHandler({snapshotDirs,authorize,signal}){
  const parts=[];
  try{for(const snapshotDir of snapshotDirs)parts.push(await createSnapshotMediaHandler({snapshotDir,authorize,...(signal===undefined?{}:{signal})}));}
  catch(error){for(const part of parts)part.close();throw error;}
  const id=lineupId(parts.map(part=>part.deck.id)),routes=new Map(),slides=[];
  parts.forEach((part,index)=>{
    const own=ROOT+part.deck.id+'/',shown=ROOT+id+'/'+index+'/';
    for(const slide of part.deck.slides){
      const src=shown+slide.src.slice(own.length);
      routes.set(src,{part,src:slide.src});
      slides.push(Object.freeze({id:index+':'+slide.id,src,part:index}));
    }
  });
  function handle(req,res){
    const found=routes.get(req.url);
    return found?found.part.handle(req,res,found.src):parts[0].handle(req,res);
  }
  return Object.freeze({deck:Object.freeze({id,slides:Object.freeze(slides)}),handle,close(){for(const part of parts)part.close();}});
}
function createPresentationMedia({snapshotDir,authorize,signal}){
  const common={authorize,...(signal===undefined?{}:{signal})};
  return Array.isArray(snapshotDir)?createLineupMediaHandler({snapshotDirs:snapshotDir,...common}):createSnapshotMediaHandler({snapshotDir,...common});
}
module.exports={lineupId,snapshotPaths,createPresentationMedia};
