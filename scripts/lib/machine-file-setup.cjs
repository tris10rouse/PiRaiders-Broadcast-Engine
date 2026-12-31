'use strict';
// Q-077: Setup writes the machine file itself (no Notepad step).
//
// Only when app/config/piraiders-app.json does not exist: it finds the
// exchange folder Google Drive for desktop keeps (in each drive letter's
// `My Drive` or its `PiRaiders` folder, where the Scheduler makes it:
// `PiRaiders Broadcast Exchange\To Engine` holding feed.json; one is
// used, several are numbered, none lets the operator paste a path), reads the
// feed id and epoch from feed.json with the Engine's bounded safe read, makes
// two new random store ids, asks which playback system this PC is (by the
// name it has in the Scheduler, paired-systems.cjs; its reports folder is
// `From Engine\<installationId>` beside `To Engine`), prints what it found and asks "Write this machine file? (Y/N)"
// (no answer in 5 minutes is no). Only on Y: app/config.json from the shipped
// SPX example when it is missing (and DATAROOT, LOG and events), then the
// machine file from the shipped source-mode example, written to a temporary
// file beside it, checked by the real loader and then linked into place
// (never over an existing file). A file the loader refuses is removed.
// It never edits or replaces an existing machine file or config.json.
// The JSON answer carries fixed codes only; only the operator's own console
// (stderr) sees the exchange and reports folders and the feed id, to confirm.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {safeReadJSON}=require('./exchange-safe-read.cjs');
const {sourceMachineFromExample}=require('./bench-test.cjs');
const {readPairedSystems,stateDirectoryFor,ENGINE_KIND}=require('./paired-systems.cjs');

const ANSWER_TIMEOUT_MS=5*60*1000,PROBE_TIMEOUT_MS=5000,EXAMPLE_MAX_BYTES=65536,FEED_MAX_BYTES=65536,MAX_LISTED=64;
const UUID4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// The Scheduler's own folder in Drive is named PiRaiders; an older exchange is in My Drive itself.
const PLACES=Object.freeze([['My Drive'],['My Drive','PiRaiders']]),TO_ENGINE='To Engine';
const MACHINE_NAME='piraiders-app.json',SOURCE_EXAMPLE='piraiders-app.source.example.json',SPX_EXAMPLE='spx-app.example.json';
const NOT_FOUND_LINE="Couldn't find the PiRaiders Broadcast Exchange folder in Google Drive. Is Drive for desktop running and signed in?";
const PASTE_PROMPT='Or paste the full path of the PiRaiders Broadcast Exchange folder (or its To Engine folder), at the top of the Drive folder or in its AppData folder, and press Enter. Enter alone stops: ';
const PAIR_TIMEOUT_MS=30*60*1000,MAX_LOOKS=200;
const REPORTS_OFF_LINE='This PC is not one of the Scheduler\'s playback systems yet, so it gets no games. Press Pair... for it in the Scheduler (Settings > General > Playback Systems), then run Setup again.';
const NOT_PAIRED_LINE='The Scheduler has no paired NDI Playback Engine this PC can see yet. In the Scheduler, open Settings > General > Playback Systems and press Pair... for this PC. Google Drive can take a minute to bring it here.';
const LOOK_PROMPT='Then press Enter here to look again, or type S and press Enter to go on without it: ';
const SYSTEM_PROMPT='Type the number of the one this PC is and press Enter. Not in the list? Press Pair... for it in the Scheduler, wait a minute, then press Enter alone to look again. S goes on without it: ';
const KEEP_PROMPT='Type the number of the one this PC is and press Enter. Enter alone changes nothing: ';
const NOT_COPIED_LINE='Google Drive has not brought that one\'s folder to this PC yet. Wait a minute, then try again.';
const NOT_A_NUMBER_LINE='That is not a number from the list.';
const CONFIRM_PROMPT='Write this machine file? (Y/N) ';
const CODES=Object.freeze(['MACHINE_FILE_EXCHANGE_NOT_FOUND','MACHINE_FILE_NOT_CHOSEN','MACHINE_FILE_DECLINED','MACHINE_FILE_EXAMPLE_MISSING',
  'MACHINE_FILE_WRITE_FAILED','MACHINE_FILE_SPX_CONFIG_FAILED','MACHINE_CONFIG_INVALID']);

function comparable(value){return process.platform==='win32'?value.toLowerCase():value;}
function defaultDriveRoots(platform=process.platform){return platform==='win32'?[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter=>letter+':\\'):[];}

// One line from an interactive console, or null (not a console, end of input,
// or no answer within the deadline). Same rule as Setup's other questions.
function defaultAsk(prompt,{input=process.stdin,output=process.stderr,timeoutMs=ANSWER_TIMEOUT_MS}={}){
  if(!input.isTTY||!output.isTTY)return Promise.resolve(null);
  return new Promise(resolve=>{
    const rl=require('node:readline').createInterface({input,output,terminal:false});
    let done=false;
    const finish=value=>{if(done)return;done=true;clearTimeout(timer);rl.close();resolve(value);};
    const timer=setTimeout(()=>finish(null),timeoutMs);
    rl.on('line',line=>finish(String(line)));
    rl.on('close',()=>finish(null));
    output.write(prompt);
  });
}

// A promise bounded in time (a missing network drive can be slow to answer).
function bounded(promise,ms,late=null){let timer;return Promise.race([promise,new Promise(resolve=>{timer=setTimeout(()=>resolve(late),ms);})]).finally(()=>clearTimeout(timer));}
async function isFile(file){try{const stat=await fs.lstat(file);return stat.isFile();}catch{return false;}}
async function isDirectory(dir){try{const stat=await fs.lstat(dir);return stat.isDirectory();}catch{return false;}}
async function missing(file){try{await fs.lstat(file);return false;}catch(error){return error&&error.code==='ENOENT';}}

// The To Engine folder holding feed.json under one root, as its real full path; null when not there.
async function exchangeUnder(folder){
  return bounded((async()=>{if(!await isDirectory(folder)||!await isFile(path.join(folder,'feed.json')))return null;
    try{return path.resolve(await fs.realpath(folder));}catch{return null;}})(),PROBE_TIMEOUT_MS);
}
// ADR: docs/adr/exchange-place.md
async function placedUnder(base,rest,statFs){
  const place=await require('./courier-module.cjs').exchangeOf(base,statFs);
  return exchangeUnder(path.join(base,...place.split('/'),...rest));
}
async function findExchanges(roots,{fs:statFs}={}){
  // All drives probed at once, so a dead network drive costs one 5 s bound, not one each; the order stays the roots'.
  // One drive's places one after the other, and none after one that didn't answer: a dead drive never holds two file threads.
  const found=[],seen=new Set(),SILENT=Symbol('silent');
  const probe=async root=>{
    const here=[];
    for(const place of PLACES){
      const real=await bounded(placedUnder(path.join(root,...place),[TO_ENGINE],statFs),PROBE_TIMEOUT_MS,SILENT);
      if(real===SILENT)break;
      if(real)here.push(real);
    }
    return here;
  };
  for(const real of (await Promise.all(roots.map(probe))).flat())
    if(!seen.has(comparable(real))){seen.add(comparable(real));found.push(real);}
  return found;
}
// A pasted path: the To Engine folder itself, or the exchange folder holding it.
// Explorer's "Copy as path" adds quotes; they are taken off.
async function pastedExchange(line,{fs:statFs}={}){
  const text=String(line||'').trim().replace(/^"(.*)"$/,'$1').trim();
  if(!text||text.length>4096||/[\x00-\x1f\x7f]/.test(text)||!path.isAbsolute(text))return null;
  const found=await exchangeUnder(path.resolve(text))||await exchangeUnder(path.join(path.resolve(text),TO_ENGINE));
  const at=found&&require('./exchange-follow.cjs').splitExchange(found,TO_ENGINE);
  return at?bounded(placedUnder(at.base,at.rest,statFs),PROBE_TIMEOUT_MS):found;
}
// The leaves under From Engine beside To Engine whose names are installation ids (lowercase UUID v4).
async function findReportFolders(toEngine){
  return bounded((async()=>{
    const fromEngine=path.join(path.dirname(toEngine),'From Engine');
    if(!await isDirectory(fromEngine))return[];
    let real,entries;try{real=path.resolve(await fs.realpath(fromEngine));entries=await fs.readdir(real,{withFileTypes:true});}catch{return[];}
    return entries.filter(entry=>entry.isDirectory()&&UUID4.test(entry.name)).map(entry=>path.join(real,entry.name)).sort().slice(0,MAX_LISTED);
  })(),PROBE_TIMEOUT_MS).then(value=>value||[]);
}
async function choose(items,{heading,prompt,ask,notice}){
  notice(heading);
  items.forEach((item,index)=>notice('  '+(index+1)+'. '+item));
  const line=await ask(prompt);
  const number=/^\s*([0-9]{1,3})\s*$/.exec(String(line??''));
  const index=number?Number(number[1])-1:-1;
  return index>=0&&index<items.length?items[index]:null;
}
// The reports folder of the playback system this PC is: {folder, system}, folder null when he goes on without
// one (or nobody answers), or {code} for a wrong number in the list of folders. With the Scheduler's list of paired
// systems (system: the entry) it is asked by name, also when there is one: that one may be another PC. Without that list (an older
// Scheduler, or Drive has not brought it yet) one folder is used and several are numbered, as before.
// current: the installation the machine file names now, whose Enter keeps it.
// again: Setup on a machine file that is there. A folder is then never taken without that list: nobody would see whose it is.
async function chooseReports({toEngine,ask=defaultAsk,notice,current=null,again=false}){
  const none=Object.freeze({folder:null,system:null}),fromEngine=path.join(path.dirname(toEngine),'From Engine');
  for(let look=0;look<MAX_LOOKS;look++){
    const [systems,leaves]=await Promise.all([bounded(readPairedSystems(fromEngine),PROBE_TIMEOUT_MS),findReportFolders(toEngine)]);
    if(!systems&&leaves.length&&!again){
      if(leaves.length===1)return{...none,folder:leaves[0]};
      const folder=await choose(leaves,{heading:'Found '+leaves.length+' playback system report folders (From Engine):',prompt:'Type the number of the one for this PC and press Enter: ',ask,notice});
      return folder?{...none,folder}:{code:'MACHINE_FILE_NOT_CHOSEN'};
    }
    const engines=(systems||[]).filter(system=>system.kind===ENGINE_KIND);
    if(engines.length){notice('Playback systems in the Scheduler:');
      engines.forEach((system,index)=>notice('  '+(index+1)+'. '+system.name+(system.installationId===current?' (this PC now)':'')));}
    else notice(NOT_PAIRED_LINE);
    const line=await ask(!engines.length?LOOK_PROMPT:current?KEEP_PROMPT:SYSTEM_PROMPT,{timeoutMs:PAIR_TIMEOUT_MS});
    const text=line===null?'s':String(line).trim();
    if(/^s$/i.test(text)||!text&&current&&engines.length)return none;
    if(!text)continue;
    const picked=/^[0-9]{1,3}$/.test(text)?engines[Number(text)-1]:null;
    if(!picked){notice(NOT_A_NUMBER_LINE);continue;}
    const folder=(await findReportFolders(toEngine)).find(leaf=>path.basename(leaf)===picked.installationId);
    if(folder)return{folder,system:picked};
    notice(NOT_COPIED_LINE);
  }
  return none;
}
async function readExample(file){
  try{
    const stat=await fs.lstat(file);if(!stat.isFile()||stat.size>EXAMPLE_MAX_BYTES)return null;
    return JSON.parse(await fs.readFile(file,'utf8'));
  }catch{return null;}
}
// The feed's id and epoch, read with the Engine's bounded safe read; the same rule the
// reader applies to feed.json. A refusal is SETUP_FEED_<code>, as Setup's feed step says it.
async function readBinding(toEngine,read){
  let feed;try{feed=(await read({root:toEngine,relative:'feed.json',limit:FEED_MAX_BYTES})).value;}
  catch(error){return{code:'SETUP_FEED_'+(error&&/^[A-Z_]{1,40}$/.test(error.message)?error.message:'INPUT_UNAVAILABLE')};}
  if(!feed||typeof feed!=='object'||Array.isArray(feed)||feed.contractVersion!=='piraiders-event-feed/1'||typeof feed.feedId!=='string'||!UUID4.test(feed.feedId)||
     !Number.isSafeInteger(feed.epoch)||feed.epoch<1||feed.epoch>999999||feed.publisher!=='PiRaiders Scheduler')return{code:'SETUP_FEED_METADATA_INVALID'};
  return{binding:{feedId:feed.feedId,epoch:feed.epoch}};
}
// Writes bytes to a new file beside `final` and links it into place: never over an existing file.
async function temporaryBeside(final,bytes){
  const temp=path.join(path.dirname(final),'.'+path.basename(final)+'.'+crypto.randomBytes(6).toString('hex')+'.tmp');
  await fs.writeFile(temp,bytes,{flag:'wx'});
  return temp;
}
async function linkInPlace(temp,final){
  try{await fs.link(temp,final);}
  finally{await fs.rm(temp,{force:true}).catch(()=>{});}
}

// answer: {ok:true, code:'MACHINE_FILE_WRITTEN', reports:'on'|'off', spxConfig:'written'|'present'}
// or {ok:false, code} with nothing written.
async function writeMachineFile({appRoot,machineFile,loadMachine,driveRoots=defaultDriveRoots(),ask=defaultAsk,
  notice=line=>process.stderr.write(line+'\n'),read=safeReadJSON,randomUUID=crypto.randomUUID}={}){
  const refused=code=>Object.freeze({ok:false,code});
  const configDir=path.dirname(machineFile);
  const example=await readExample(path.join(configDir,SOURCE_EXAMPLE));
  if(!example)return refused('MACHINE_FILE_EXAMPLE_MISSING');

  // 1. The exchange folder.
  const found=await findExchanges(driveRoots);
  let toEngine;
  if(found.length===1)toEngine=found[0];
  else if(found.length>1){
    toEngine=await choose(found,{heading:'Found '+found.length+' PiRaiders Broadcast Exchange folders in Google Drive:',prompt:'Type the number of the one this PC uses and press Enter: ',ask,notice});
    if(!toEngine)return refused('MACHINE_FILE_NOT_CHOSEN');
  }else{
    notice(NOT_FOUND_LINE);
    const line=await ask(PASTE_PROMPT);
    toEngine=line===null||!String(line).trim()?null:await pastedExchange(line);
    if(!toEngine)return refused('MACHINE_FILE_EXCHANGE_NOT_FOUND');
  }

  // 2. The feed id and epoch.
  const feed=await readBinding(toEngine,read);
  if(!feed.binding)return refused(feed.code);

  // 3. The reports folder.
  const system=await chooseReports({toEngine,ask,notice}),reports=system.folder;
  if(system.code)return refused(system.code);

  // 4. The file, from the shipped example: only its placeholders replaced.
  let machine;
  try{machine=sourceMachineFromExample(example,{mediaRoot:toEngine,canonicalRoot:toEngine,binding:feed.binding,randomUUID});}
  catch{return refused('MACHINE_FILE_EXAMPLE_MISSING');}
  if(machine.source.journalStoreId===machine.source.approvalStoreId)return refused('MACHINE_FILE_WRITE_FAILED');
  if(reports)machine.source.reports={folder:reports,stateDirectory:await stateDirectoryFor(appRoot,system.system)};

  // 5. Confirm on the console.
  notice('Setup will write the machine file app\\config\\'+MACHINE_NAME+' with:');
  notice('  Exchange folder: '+toEngine);
  notice('  Feed id: '+feed.binding.feedId);
  notice('  Epoch: '+feed.binding.epoch);
  if(system.system)notice('  Playback system: '+system.system.name);
  notice('  Reports folder: '+(reports||'off'));
  if(!reports)notice(REPORTS_OFF_LINE);
  const yes=await ask(CONFIRM_PROMPT);
  if(yes===null||!/^\s*y\s*$/i.test(yes))return refused('MACHINE_FILE_DECLINED');

  // 6. Write to a temporary file, check it with the loader, then config.json, then link it in.
  if(!await missing(machineFile))return refused('MACHINE_FILE_WRITE_FAILED');
  let temp;
  try{temp=await temporaryBeside(machineFile,JSON.stringify(machine,null,2)+'\n');}catch{return refused('MACHINE_FILE_WRITE_FAILED');}
  try{
    try{await loadMachine(temp);}catch{return refused('MACHINE_CONFIG_INVALID');}
    let spxConfig='present';
    const spxFile=path.join(appRoot,machine.spxConfigFile);
    if(await missing(spxFile)){
      try{
        const bytes=await fs.readFile(path.join(configDir,SPX_EXAMPLE));
        if(bytes.length>EXAMPLE_MAX_BYTES)throw Error('large');
        JSON.parse(bytes.toString('utf8'));
        await fs.writeFile(spxFile,bytes,{flag:'wx'});spxConfig='written';
      }catch{return refused('MACHINE_FILE_SPX_CONFIG_FAILED');}
    }
    // A refusal from here on takes back what this run wrote: config.json and the empty folders it made.
    const made=[];
    const undo=async()=>{for(const dir of made.reverse())await fs.rmdir(dir).catch(()=>{});
      if(spxConfig==='written')await fs.rm(spxFile,{force:true}).catch(()=>{});};
    try{for(const dir of ['DATAROOT','LOG','events']){const full=path.join(appRoot,dir);if(await missing(full)){await fs.mkdir(full);made.push(full);}
      else if(!await isDirectory(full))throw Error('not a folder');}}
    catch{await undo();return refused('MACHINE_FILE_SPX_CONFIG_FAILED');}
    try{await linkInPlace(temp,machineFile);temp=null;}
    catch{await undo();return refused('MACHINE_FILE_WRITE_FAILED');}
    return Object.freeze({ok:true,code:'MACHINE_FILE_WRITTEN',reports:reports?'on':'off',spxConfig});
  }finally{if(temp)await fs.rm(temp,{force:true}).catch(()=>{});}
}

module.exports={writeMachineFile,defaultAsk,defaultDriveRoots,findExchanges,pastedExchange,findReportFolders,CODES,
  chooseReports,NOT_FOUND_LINE,REPORTS_OFF_LINE,NOT_PAIRED_LINE,LOOK_PROMPT,SYSTEM_PROMPT,KEEP_PROMPT,NOT_COPIED_LINE,CONFIRM_PROMPT,MACHINE_NAME};
