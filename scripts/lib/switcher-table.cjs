'use strict';
// Issue #311: which switcher button (a RossTalk GPI number) does what, on which output.
// It is the machine file's `rossTalk.commandMap`. A value is an action alone, which is
// Output 1 (every file before this one), or `<output>:<action>`, or `all:stop`, or `item:<name>`,
// which plays the item with that name wherever it is in the game that is on.
// ADR: docs/adr/game-outputs.md
const fs=require('node:fs/promises'),path=require('node:path');
const {randomBytes}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {normalizeRossTalkConfig,commandTarget,itemName}=require('./rosstalk-protocol.cjs');
const MAX_ROWS=64,MAX_BYTES=1024*1024;
// The last digit is always the same action, so he can remember it: 12 is Next on Output 2.
const PATTERN=Object.freeze([[1,'launch'],[2,'next'],[3,'previous'],[4,'auto'],[6,'manual'],[8,'stop']]);
const STOP_ALL=99;
function freeze(rows){return Object.freeze(rows.sort((a,b)=>a.gpi-b.gpi).map(row=>Object.freeze(row)));}
// A file whose every value is an action alone was written before the other outputs had
// buttons: they get theirs by the pattern, on numbers the file does not use.
function switcherTable(commandMap){
  const rows=Object.entries(commandMap).map(([gpi,value])=>({gpi:Number(gpi),...commandTarget(value)}));
  if(!Object.values(commandMap).some(value=>value.includes(':'))){
    const used=new Set(rows.map(row=>row.gpi)),added=[2,3].flatMap(output=>PATTERN.map(([digit,action])=>({gpi:(output-1)*10+digit,output,action})));
    added.push({gpi:STOP_ALL,output:'all',action:'stop'});
    rows.push(...added.filter(row=>!used.has(row.gpi)).slice(0,Math.max(0,MAX_ROWS-rows.length)));
  }
  return freeze(rows);
}
function commandMapOf(rows){return Object.fromEntries(rows.map(row=>[String(row.gpi),row.output+':'+(row.output==='item'?row.item:row.action)]));}
// The page's rows, checked by the same rules as the machine file: {rows} or {code}.
function checkRows(raw,rossTalk){
  const refused=code=>({rows:null,code});
  if(!Array.isArray(raw))return refused('INVALID_REQUEST');
  if(!raw.length)return refused('SWITCHER_EMPTY');
  if(raw.length>MAX_ROWS)return refused('SWITCHER_FULL');
  const rows=[],seen=new Set();
  for(const row of raw){
    if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).sort().join()!==(row.output==='item'?'action,gpi,item,output':'action,gpi,output'))return refused('INVALID_REQUEST');
    const {gpi,output,action,item}=row;
    if(!Number.isSafeInteger(gpi)||gpi<0||gpi>65535)return refused('SWITCHER_NUMBER');
    if(seen.has(gpi))return refused('SWITCHER_TWICE');
    if(output==='item'){
      if(action!=='launch')return refused('INVALID_REQUEST');
      if(!itemName(item))return refused('SWITCHER_ITEM');
      seen.add(gpi);rows.push({gpi,output,action,item});continue;
    }
    if(typeof action!=='string'||![1,2,3,'all'].includes(output)||!commandTarget(output+':'+action))return refused('INVALID_REQUEST');
    seen.add(gpi);rows.push({gpi,output,action});
  }
  try{normalizeRossTalkConfig({...rossTalk,commandMap:commandMapOf(rows)});}catch{return refused('INVALID_REQUEST');}
  return{rows:freeze(rows),code:null};
}
// Changes only the table in the machine file, from `known`, the one this PC works with. The new file is
// written beside the old one and renamed over it. Null when saved, else why not.
async function saveSwitcherTable({machineFile,rows,known}){
  const failed='SWITCHER_NOT_SAVED',changed='SWITCHER_FILE_CHANGED';
  const temp=path.join(path.dirname(machineFile),'.'+path.basename(machineFile)+'.'+randomBytes(6).toString('hex')+'.tmp');
  let placed=false;
  try{
    const found=await fs.lstat(machineFile);if(!found.isFile()||found.size>MAX_BYTES)return failed;
    const before=await fs.readFile(machineFile),text=before.toString('utf8'),old=JSON.parse(text);
    // Changed by hand since it was read: his own change is kept.
    if(!isDeepStrictEqual(old.rossTalk.commandMap,{...known}))return changed;
    const rossTalk={...old.rossTalk,commandMap:commandMapOf(rows)},line=text.includes('\r\n')?'\r\n':'\n';
    normalizeRossTalkConfig(rossTalk);
    const next=JSON.stringify({...old,rossTalk},null,2).split('\n').join(line)+line;
    if(!isDeepStrictEqual(JSON.parse(next),{...old,rossTalk}))return failed;
    const handle=await fs.open(temp,'wx',found.mode&0o777);
    try{await handle.writeFile(next);await handle.sync();}finally{await handle.close();}
    if(!(await fs.readFile(machineFile)).equals(before))return changed;
    await fs.rename(temp,machineFile);placed=true;return null;
  }catch{return failed;}
  finally{if(!placed)await fs.rm(temp,{force:true}).catch(()=>{});}
}
module.exports={switcherTable,commandMapOf,checkRows,saveSwitcherTable,MAX_ROWS};
