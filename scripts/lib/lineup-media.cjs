'use strict';
// Several buttons' verified snapshots, graphics and videos, as one deck, in order: one
// output's lineup. ADR: docs/adr/game-outputs.md
const {createHash}=require('node:crypto');
const path=require('node:path');
const {createSnapshotMediaHandler}=require('./snapshot-media-handler.cjs');
const {isGraphicPart,createGraphicMediaHandler}=require('./graphics-media.cjs');
const {isVideoPart,createVideoMediaHandler}=require('./videos-media.cjs');
const MAX_PARTS=128,ROOT='/piraiders/media/';
function lineupId(ids){return 'lineup-'+createHash('sha256').update(JSON.stringify(ids)).digest('hex').slice(0,40);}
// A graphic or a video: one place of the lineup that needs no approval, and that Auto never moves onto or away from.
function isItemPart(value){return isGraphicPart(value)||isVideoPart(value);}
function snapshotPath(value){return isItemPart(value)||typeof value==='string'&&path.isAbsolute(value);}
// One snapshot folder, graphic or video, or a lineup of two or more.
function snapshotPaths(value){return Array.isArray(value)?value.length>1&&value.length<=MAX_PARTS&&value.every(snapshotPath):snapshotPath(value);}
async function createLineupMediaHandler({snapshotDirs,authorize,signal}){
  const parts=[];
  try{for(const snapshotDir of snapshotDirs)parts.push(await createPresentationMedia({snapshotDir,authorize,signal}));}
  catch(error){for(const part of parts)part.close();throw error;}
  const id=lineupId(parts.map(part=>part.deck.id)),routes=new Map(),slides=[];
  parts.forEach((part,index)=>{
    const single=part.graphics||part.videos,own=ROOT+part.deck.id+'/',shown=ROOT+id+'/'+index+'/';
    for(const slide of part.deck.slides){
      const src=single?slide.src:shown+slide.src.slice(own.length);
      if(!single)routes.set(src,{part,src:slide.src});
      // A graphic or video keeps its id wherever it stands, so a new order never swaps the one that is on.
      slides.push(Object.freeze({id:single?part.deck.id:index+':'+slide.id,src,part:index,...(slide.hold?{hold:true}:{})}));
    }
  });
  function handle(req,res){
    const found=routes.get(req.url);
    return found?found.part.handle(req,res,found.src):parts[0].handle(req,res);
  }
  return Object.freeze({deck:Object.freeze({id,slides:Object.freeze(slides)}),handle,graphics:Object.freeze(parts.flatMap(part=>part.graphics||[])),videos:Object.freeze(parts.flatMap(part=>part.videos||[])),close(){for(const part of parts)part.close();}});
}
function createPresentationMedia({snapshotDir,authorize,signal}){
  if(isGraphicPart(snapshotDir))return Promise.resolve(createGraphicMediaHandler({spec:snapshotDir,authorize}));
  if(isVideoPart(snapshotDir))return Promise.resolve(createVideoMediaHandler({spec:snapshotDir}));
  const common={authorize,...(signal===undefined?{}:{signal})};
  return Array.isArray(snapshotDir)?createLineupMediaHandler({snapshotDirs:snapshotDir,...common}):createSnapshotMediaHandler({snapshotDir,...common});
}
module.exports={isItemPart,lineupId,snapshotPaths,createPresentationMedia};
