'use strict';
const fs=require('node:fs/promises');
const PLAYER_GONE_MS=15000,LOOK_MS=100,LATER_MS=Object.freeze([5000,30000,120000,600000,3600000]);
/** Waits until no player runs from an event's folder. Windows lets nobody write to a library that a running program has
 * loaded, so the folder's own NDI library, opened for writing, tells: an ended player keeps it until it is really gone,
 * and no output can send without it. Resolves true once it is free, or false when it is still held after `ms`.
 */
async function playerGone(library,{ms=PLAYER_GONE_MS}={}){
  const deadline=performance.now()+ms;
  for(;;){
    try{await(await fs.open(library,'r+')).close();return true;}catch(error){if(error.code==='ENOENT')return true;}
    if(performance.now()>=deadline)return false;
    await new Promise(resolve=>setTimeout(resolve,LOOK_MS));
  }
}
/** Tries until the folder is gone, or throws the last refusal after `ms`. Not `maxRetries`: Node repeats that at every
 * level of the folder, so one held file deep in the browser's own folder took minutes.
 */
async function removeFolder(directory,ms){
  const deadline=performance.now()+ms;
  for(;;){
    try{return await fs.rm(directory,{recursive:true,force:true});}catch(error){if(performance.now()>=deadline)throw error;}
    await new Promise(resolve=>setTimeout(resolve,LOOK_MS));
  }
}
/** A folder that something else still holds, such as a virus scanner: tried again later, and never a reason to stay open for. */
function removeLater(directory,delays=LATER_MS){
  const [wait,...rest]=delays;if(wait===undefined)return;
  setTimeout(()=>{void fs.rm(directory,{recursive:true,force:true}).catch(()=>removeLater(directory,rest));},wait).unref();
}
module.exports={playerGone,removeFolder,removeLater};
