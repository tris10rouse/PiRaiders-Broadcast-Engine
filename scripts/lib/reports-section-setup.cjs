'use strict';
// Setup on a PC that already has its machine file: which playback system it is, when that is still open (EXCHANGE_SETUP.md).
//
// Asked when the file has no `source.reports` (Setup ran before Pair… in the Scheduler), or names a folder although the
// Scheduler knows several Engines or no longer knows this one (the wrong one may be chosen; Enter keeps it). Changes `source.reports` and, in a `courier` section that names only the old system, its board.
// Every other value stays. The new file is checked by the real loader beside the old one, then renamed over it.
// A PC that was paired as another one gets a pairing of its own there (stateDirectoryFor). The answer carries fixed words and codes only.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {defaultAsk,chooseReports}=require('./machine-file-setup.cjs');
const {readPairedSystems,stateDirectoryFor,ENGINE_KIND}=require('./paired-systems.cjs');
const CODES=Object.freeze(['REPORTS_SETUP_NOT_CHOSEN','REPORTS_SETUP_REFUSED','REPORTS_SETUP_WRITE_FAILED']);
const CHANGED_LINE='This PC is now set up as ';
const RESTART_LINE='If PiRaiders is running, quit it from its icon and start it again. Then enter the pairing code in Settings, This PC.';

// {state:'on'|'off', change:'not-asked'|'kept'|'changed'|'failed', code:null or one of CODES}
async function reportsSectionSetup({machine,machineFile,loadMachine,ask=defaultAsk,notice=line=>process.stderr.write(line+'\n')}={}){
  const have=machine.source?.reports||null,answer=(change,code=null,on=!!have)=>Object.freeze({state:on?'on':'off',change,code});
  if(!machine.source)return answer('not-asked');
  // The folders beside the feed where the exchange is now, which may have moved into AppData.
  const now=await require('./exchange-follow.cjs').followMachine(machine),toEngine=now.source.expectedCanonicalRoot;
  const current=have?path.basename(have.folder):null,systems=await readPairedSystems(path.join(path.dirname(toEngine),'From Engine'));
  const engines=(systems||[]).filter(s=>s.kind===ENGINE_KIND);
  if(have&&(!engines.length||engines.length===1&&engines[0].installationId===current))return answer('not-asked');
  const picked=await chooseReports({toEngine,ask,notice,current});
  if(picked.code)return answer('failed','REPORTS_SETUP_NOT_CHOSEN');
  if(!picked.folder||path.basename(picked.folder)===current)return answer('kept');
  const temp=path.join(path.dirname(machineFile),'.'+path.basename(machineFile)+'.'+crypto.randomBytes(6).toString('hex')+'.tmp');
  try{
    const before=await fs.readFile(machineFile),text=before.toString('utf8'),next=JSON.parse(text);
    next.source.reports={folder:picked.folder,stateDirectory:await stateDirectoryFor(machine.appRoot,picked.system)};
    const old=(systems||[]).find(s=>s.installationId===current),boards=next.courier?.boards;
    if(old&&picked.system&&Array.isArray(boards)&&boards.length===1&&boards[0]===old.boardKey)next.courier.boards=[picked.system.boardKey];
    const line=text.includes('\r\n')?'\r\n':'\n';
    await fs.writeFile(temp,(JSON.stringify(next,null,2)+'\n').split('\n').join(line),{flag:'wx'});
    try{await loadMachine(temp);}catch{return answer('failed','REPORTS_SETUP_REFUSED');}
    if(!(await fs.readFile(machineFile)).equals(before))return answer('failed','REPORTS_SETUP_WRITE_FAILED');
    await fs.rename(temp,machineFile);
  }catch{return answer('failed','REPORTS_SETUP_WRITE_FAILED');}
  finally{await fs.rm(temp,{force:true}).catch(()=>{});}
  notice(CHANGED_LINE+(picked.system?.name||path.basename(picked.folder))+'. '+RESTART_LINE);
  return answer('changed',null,true);
}
module.exports={reportsSectionSetup,CODES,RESTART_LINE};
