'use strict';
// #325: Setup turns on school logos and colours: it adds the machine file's `courier` section (COURIER_MODULE.md).
//
// Only when the checked machine file has reports on and no `courier` section: it reads the board lists in the exchange
// (`To Boards/<boardKey>/list.json`, the courier module's own read and rules), shows the playback systems by name on
// the operator's console and asks which one this PC is (several are taken, for an older setup's display lists). When the
// Scheduler's list of paired systems says whose reports folder this PC has, that is the answer and nothing is asked.
// Only with a playback system: it makes the two fixed folders
// outside the app (C:\PiRaiders Files\Logos and \Colours) and adds the section at the end of the machine file. Every
// other byte of the file stays as it was. The new file is checked by the real loader beside the old one, then renamed
// over it. A `courier` section that is there is never read for change, asked about or edited.
// The answer carries fixed words and codes only; board names, keys and folders go to the console (stderr) alone.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {defaultAsk}=require('./machine-file-setup.cjs');

const TO_ENGINE='To Engine',TO_BOARDS='To Boards',MAX_BOARDS=8,MAX_LISTED=64,LOOK_TIMEOUT_MS=10000;
const FILES_FOLDER='PiRaiders Files',FOLDERS=Object.freeze({school_colours:'Colours',logos:'Logos'}),STATE_DIRECTORY='private/courier';
const CODES=Object.freeze(['COURIER_SETUP_REPORTS_OFF','COURIER_SETUP_NO_BOARD_LIST','COURIER_SETUP_NOT_CHOSEN','COURIER_SETUP_FOLDER_FAILED',
  'COURIER_SETUP_REFUSED','COURIER_SETUP_WRITE_FAILED']);
const NO_LIST_LINE='School logos and colours stay off: the exchange has no playback system list this PC can read yet. Pair this PC with the Scheduler (Settings, This PC), let Google Drive finish copying, then run Setup again.';
const BOARDS_PROMPT='Type the number of the playback system this PC is (its NDI Playback Engine in the Scheduler) and press Enter. Not in the list? Press Enter alone: logos and colours stay off. Pair this PC with the Scheduler, then run Setup again: ';
const ADDED_LINE='School logos and colours are on. They start copying the next time PiRaiders starts.';

// C:\PiRaiders Files on Windows; elsewhere there is no fixed place (tests give one).
function defaultFilesRoot(platform=process.platform,env=process.env){
  if(platform!=='win32')return null;
  const drive=/^[A-Za-z]:$/.test(env.SystemDrive||'')?env.SystemDrive:'C:';
  return drive+'\\'+FILES_FOLDER;
}
// The folder the exchange is in, or null; an exchange at the top of a drive is in X:\, not X:.
function driveFolderOf(toEngine){
  const at=require('./exchange-follow.cjs').splitExchange(toEngine,TO_ENGINE);
  return at?at.base.replace(/^([A-Za-z]:)$/,'$1\\'):null;
}
const comparable=value=>process.platform==='win32'?value.toLowerCase():value;
function within(root,file){const rel=path.relative(comparable(root),comparable(file));return rel===''||!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);}
function bounded(promise,ms){let timer;return Promise.race([promise,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),ms);})]).finally(()=>clearTimeout(timer));}

// The boards whose list reads by the courier's rules, in key order, and how many board folders did not read.
async function readBoards(driveFolder){
  const {exchangeOf,readBoardList,boardListValidator}=require('./courier-module.cjs'),{BOARD_KEY_RE}=require('../../vendor/courier/core/boardlist.js');
  const place=await exchangeOf(driveFolder);
  let entries;try{entries=await fs.readdir(path.join(driveFolder,...place.split('/'),TO_BOARDS),{withFileTypes:true});}catch{return{boards:[],unread:0};}
  const keys=entries.filter(entry=>entry.isDirectory()&&BOARD_KEY_RE.test(entry.name)).map(entry=>entry.name).sort().slice(0,MAX_LISTED);
  const valid=boardListValidator(),read=await Promise.all(keys.map(boardKey=>readBoardList({root:driveFolder,boardKey,prior:null,valid,place})));
  const boards=read.filter(list=>list.result==='applied').map(list=>({key:list.doc.boardKey,name:list.doc.boardName}));
  return{boards,unread:keys.length-boards.length};
}
// '1, 3' as the boards at those places; null for anything else, the same board twice counted once.
function chosen(line,boards){
  if(!/^\s*[0-9]{1,3}(?:[\s,]+[0-9]{1,3})*\s*$/.test(line))return null;
  const places=[...new Set(line.match(/[0-9]+/g).map(Number))];
  return places.length<=MAX_BOARDS&&places.every(n=>n>=1&&n<=boards.length)?places.sort((a,b)=>a-b).map(n=>boards[n-1].key):null;
}
// The machine file's text with the section added as its last member, every other byte kept.
function withSection(text,section){
  const end=text.lastIndexOf('}'),before=text.slice(0,end).trimEnd(),line=text.includes('\r\n')?'\r\n':'\n';
  return before+','+line+'  "courier": '+JSON.stringify(section,null,2).split('\n').join(line+'  ')+line+text.slice(end);
}
// Makes a folder unless it is there; a link or a file of that name refuses. The ones made are kept for undo.
async function makeFolder(folder,made){
  try{await fs.mkdir(folder);made.push(folder);}catch(error){if(!error||error.code!=='EEXIST')throw error;}
  if(!(await fs.lstat(folder)).isDirectory())throw Error('not a folder');
}

// {state:'present'|'off', change:'not-asked'|'declined'|'added'|'failed', code:null or one of CODES}
async function courierSectionSetup({machine,machineFile,loadMachine,filesRoot=defaultFilesRoot(),ask=defaultAsk,notice=line=>process.stderr.write(line+'\n')}={}){
  const answer=(state,change,code=null)=>Object.freeze({state,change,code}),off=(change,code)=>answer('off',change,code);
  if(machine.courier)return answer('present','not-asked');
  if(!machine.source||!machine.source.reports)return off('not-asked','COURIER_SETUP_REPORTS_OFF');
  // The PiRaiders folder in Drive is the one the exchange is in, wherever in it the exchange is now.
  const driveFolder=driveFolderOf(machine.source.expectedCanonicalRoot);
  const own=await require('./paired-systems.cjs').systemOfFolder(machine.source.reports.folder).catch(()=>null);
  const {boards,unread}=own?{boards:[{key:own.boardKey,name:own.name}],unread:0}:driveFolder&&await bounded(readBoards(driveFolder).catch(()=>null),LOOK_TIMEOUT_MS)||{boards:[],unread:0};
  if(!boards.length){notice(NO_LIST_LINE);return off('not-asked','COURIER_SETUP_NO_BOARD_LIST');}
  if(!filesRoot||within(path.dirname(machine.appRoot),filesRoot)||within(filesRoot,machine.appRoot))return off('failed','COURIER_SETUP_FOLDER_FAILED');
  const folders=Object.fromEntries(Object.entries(FOLDERS).map(([job,name])=>[job,path.join(filesRoot,name)]));

  notice(own?'School logos and colours for '+own.name+' are kept in:':'School logos and colours are off on this PC. Setup can turn them on and keep the files in:');
  notice('  '+folders.logos);notice('  '+folders.school_colours);
  let keys=[own?.boardKey];
  if(!own){
    notice('Playback systems in the exchange:');
    boards.forEach((board,index)=>notice('  '+(index+1)+'. '+board.name+' ('+board.key+')'));
    if(unread)notice('  '+(unread===1?'One more has':unread+' more have')+' no list this PC can read yet.');
    const line=await ask(BOARDS_PROMPT);
    if(line===null||!String(line).trim())return off('declined',null);
    keys=chosen(String(line),boards);
    if(!keys)return off('failed','COURIER_SETUP_NOT_CHOSEN');
  }

  const made=[],temp=path.join(path.dirname(machineFile),'.'+path.basename(machineFile)+'.'+crypto.randomBytes(6).toString('hex')+'.tmp');
  let placed=false;
  try{
    const {probeFolder}=require('./courier-module.cjs');
    try{
      await makeFolder(filesRoot,made);
      for(const folder of Object.values(folders)){await makeFolder(folder,made);if(!(await probeFolder(folder)).writable)throw Error('not writable');}
    }catch{return off('failed','COURIER_SETUP_FOLDER_FAILED');}
    const jobs=Object.fromEntries(Object.entries(folders).map(([job,folder])=>[job,{on:true,folder}]));
    const section={driveFolder,stateDirectory:STATE_DIRECTORY,boards:keys,jobs};
    try{
      const before=await fs.readFile(machineFile),text=before.toString('utf8'),old=JSON.parse(text);
      if(Object.hasOwn(old,'courier'))return off('failed','COURIER_SETUP_WRITE_FAILED');   // added by someone meanwhile: left alone
      const next=withSection(text,section);
      if(!isDeepStrictEqual(JSON.parse(next),{...old,courier:section}))return off('failed','COURIER_SETUP_WRITE_FAILED');
      await fs.writeFile(temp,next,{flag:'wx'});
      try{await loadMachine(temp);}catch{return off('failed','COURIER_SETUP_REFUSED');}
      if(!(await fs.readFile(machineFile)).equals(before))return off('failed','COURIER_SETUP_WRITE_FAILED');
      await fs.rename(temp,machineFile);placed=true;
    }catch{return off('failed','COURIER_SETUP_WRITE_FAILED');}
    notice(ADDED_LINE);
    return answer('present','added');
  }finally{
    if(!placed){await fs.rm(temp,{force:true}).catch(()=>{});for(const folder of made.reverse())await fs.rmdir(folder).catch(()=>{});}
  }
}

module.exports={courierSectionSetup,driveFolderOf,defaultFilesRoot,CODES,NO_LIST_LINE,BOARDS_PROMPT,ADDED_LINE};
