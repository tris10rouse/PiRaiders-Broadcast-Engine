#!/usr/bin/env node
'use strict';
// BE-006 item 5b part 1: the operator's setup command for a source machine.
//
//   node scripts/piraiders-setup.cjs --machine <absolute path to machine.json> [--pin-offline]
//
// --pin-offline (5b-3): afterwards, save the offline pin of every current
// confirmation whose button was prepared online, so it can start from the
// cache with the exchange folder gone. Run it while the app is closed.
// Checks the machine file and the source root, reads the feed with the
// retained binding, and sets up the journal and the approval list once.
// Safe to run again: it changes nothing when both stores are there.
// Prints one JSON line with steps and codes only (no paths or ids), and
// `graphics` (Q-019): the OpenGL 4.5 check code, whether the check ran, the
// machine file's renderer setting and the renderer chosen (gpu or software);
// `vcRuntime` (Q-027): whether this PC has the Microsoft x64 VC++ runtime
// Caspar needs. When it is missing or older, and the console is interactive,
// Setup asks "Install the Microsoft Visual C++ Runtime now? (Y/N)" and runs
// the bundled runtime/vcredist/VC_redist.x64.exe only on Y; otherwise it
// installs nothing and prints the one-line next step on the console (stderr).
// Not asked with --pin-offline. A report, never a refusal.
// Remote Game Day (Q-044): when the machine file lists other computers
// (remoteGameDay.allowedAddresses), Setup prints one Windows firewall command
// on the console (stderr) for the operator to review and run as an
// administrator: inbound, TCP, the SPX port only, remote address = the list.
// It never runs it. Nothing is printed for an empty list or with --pin-offline.
// Start at sign-in (Q-059): `autostart` {state: on|off|old|moved|unknown, change}.
// On an interactive console, when the PiRaiders shortcut in this user's
// Startup folder is not this folder's, Setup asks "Start PiRaiders when you
// sign in to this PC? (Y/N)" (no answer in 5 minutes is no); this folder's old
// shortcut (to Launch-PiRaiders.cmd, state old) is replaced without asking (Q-135);
// `--autostart on|off` sets it without asking; --pin-offline never asks.
// A failed change (change 'failed') makes the exit 1.
// The machine file (Q-077): when app/config/piraiders-app.json does not exist
// yet and Setup runs without arguments, Setup writes it itself after the
// operator's Y (lib/machine-file-setup.cjs), then carries on as below; the
// answer then has `machineFile` 'written' (absent otherwise). Without a Y,
// nothing is written and the answer is step 'machine-file' with its code.
// An existing machine file or config.json is never replaced, and edited only as the next lines say.
// Which playback system this PC is: while it is not paired and that is still open, Setup without arguments asks
// (lib/reports-section-setup.cjs) and changes `source.reports`; `reports` {state: on|off, change, code}; a failed
// change makes the exit 1.
// School logos and colours (#325): when the machine file has reports on and no
// `courier` section, Setup asks which boards of the exchange this PC serves
// and adds that section, nothing else (lib/courier-section-setup.cjs). Only
// without arguments. `courier` {state: present|off, change, code}; a failed
// change makes the exit 1, no board list or no answer does not.
// Windows Firewall (#376): `firewall` {state, change}. When this PC's rules for
// PiRaiders are not in place, Setup asks once and Windows asks for an administrator
// (lib/windows-firewall.cjs); `--firewall on|off` does it without Setup's question.
// The remote Game Day command above is printed only when those rules are not in place.
// Exit 0 done, 1 refused, 2 wrong arguments.
const path=require('node:path');
const fs=require('node:fs/promises');
const {firewallNotice}=require('./lib/remote-game-day.cjs');
const {graphicsFor}=require('./lib/graphics-check.cjs');
const {vcRuntimeSetup,vcRuntimeReport}=require('./lib/vc-runtime.cjs');
const {autostartSetup}=require('./lib/autostart.cjs');
const {firewallSetup}=require('./lib/windows-firewall.cjs');
const {loadGameDayMachineConfig}=require('./lib/game-day-catalog.cjs');
const {setupSourceMachine,pinOfflineApprovals}=require('./lib/exchange-setup.cjs');
const {writeMachineFile}=require('./lib/machine-file-setup.cjs');
const {courierSectionSetup}=require('./lib/courier-section-setup.cjs');
const {reportsSectionSetup}=require('./lib/reports-section-setup.cjs');

const PAIR_LINE='One step left: start PiRaiders, open Settings, This PC, and enter the pairing code the Scheduler shows for this PC. Until then it gets no games.';

function parsed(argv){
  const pin=argv.length===3&&argv[2]==='--pin-offline';
  const autostart=argv.length===4&&argv[2]==='--autostart'&&(argv[3]==='on'||argv[3]==='off')?argv[3]:null;
  const firewall=argv.length===4&&argv[2]==='--firewall'&&(argv[3]==='on'||argv[3]==='off')?argv[3]:null;
  if(argv.length!==2&&!pin&&!autostart&&!firewall||argv[0]!=='--machine'||typeof argv[1]!=='string'||!path.isAbsolute(argv[1]))return null;
  return{file:path.resolve(argv[1]),pin,autostart,firewall};
}
// The SPX port from the SPX configuration file (bounded read); null when unreadable.
async function spxPort(machine){
  try{
    const file=path.join(machine.appRoot,machine.spxConfigFile),stat=await fs.lstat(file);
    if(!stat.isFile()||stat.size>65536)return null;
    const port=JSON.parse(await fs.readFile(file,'utf8'))?.general?.port;
    return Number.isSafeInteger(port)&&port>=1&&port<=65535?port:null;
  }catch{return null;}
}
// Only the fixed machine file, only when it is missing, only without --pin-offline, --autostart or --firewall.
async function machineFileMissing(args,appRoot){
  if(args.pin||args.autostart||args.firewall)return false;
  const fixed=path.join(path.resolve(appRoot),'config','piraiders-app.json'),same=process.platform==='win32'?(a,b)=>a.toLowerCase()===b.toLowerCase():(a,b)=>a===b;
  if(!same(args.file,fixed))return false;
  try{await fs.lstat(args.file);return false;}catch(error){return Boolean(error&&error.code==='ENOENT');}
}
async function main(argv,{appRoot=path.resolve(__dirname,'..'),nodeExecutable=process.execPath,graphicsCheck={},vcRuntime={},autostart={},firewall={},machineFile={},reports={},courier={},notice=line=>process.stderr.write(line+'\n')}={}){
  const args=parsed(argv);
  if(!args)return{exitCode:2,answer:{ok:false,step:'arguments',code:'SETUP_USAGE',done:{}}};
  const loadMachine=file=>loadGameDayMachineConfig(file,{appRoot,nodeExecutable,graphicsCheck});
  let written=false;
  if(await machineFileMissing(args,appRoot)){
    const made=await writeMachineFile({appRoot:path.resolve(appRoot),machineFile:args.file,notice,loadMachine,...machineFile});
    if(!made.ok)return{exitCode:1,answer:{ok:false,step:'machine-file',code:made.code,done:{}}};
    written=true;
  }
  let machine,system=null;
  try{machine=await loadMachine(args.file);}
  catch(error){return{exitCode:1,answer:{ok:false,step:'machine',code:error&&error.code==='COURIER_CONFIG_INVALID'?error.code:'MACHINE_CONFIG_INVALID',done:{}}};}
  // Just written: asked there already.
  if(!written&&!args.pin&&!args.autostart&&!args.firewall){
    system=await reportsSectionSetup({machine,machineFile:args.file,notice,loadMachine,...(machineFile.ask?{ask:machineFile.ask}:{}),...reports});
    if(system.change==='changed')machine=await loadMachine(args.file);
  }
  const answer=args.pin?await pinOfflineApprovals(machine):await setupSourceMachine(machine);
  // #325: the boards this PC serves, asked once the machine file, exchange and stores are good.
  const school=answer.ok&&!args.pin&&!args.autostart&&!args.firewall?await courierSectionSetup({machine,machineFile:args.file,notice,loadMachine,...courier}):null;
  // Q-019: the OpenGL check and renderer choice, reported only; never a refusal.
  const graphics=await graphicsFor(machine,graphicsCheck);
  // Q-027: the VC++ runtime, and the installer only after the operator's Y.
  const vc=args.pin?{...await vcRuntimeReport(vcRuntime),install:'not-asked',after:null}:await vcRuntimeSetup({appRoot,...(args.firewall?{ask:async()=>null}:{}),...vcRuntime});
  // Q-059: start at sign-in, asked once or set by --autostart on|off.
  const start=await autostartSetup({appRoot,request:args.autostart,interactive:!args.pin&&!args.firewall,...autostart});
  const wall=await firewallSetup({appRoot,machineFile:args.file,nodeExecutable,request:args.firewall,interactive:!args.pin&&!args.autostart,notice,...firewall});
  // Q-044: the firewall command for remote Game Day, printed, never run; not needed once the rules above are in place.
  const allowedAddresses=machine.remoteGameDay.allowedAddresses;
  if(!args.pin&&args.firewall!=='off'&&wall.state!=='ready'&&allowedAddresses.length)for(const line of firewallNotice({allowedAddresses,port:await spxPort(machine)}))notice(line);
  // Set up as a playback system, and its code not entered yet.
  if(answer.ok&&!args.pin&&!args.autostart&&!args.firewall&&machine.source.reports&&
    await fs.lstat(path.join(machine.source.reports.stateDirectory,'pairing.json')).then(()=>false,error=>error?.code==='ENOENT'))notice(PAIR_LINE);
  return{exitCode:answer.ok&&start.change!=='failed'&&wall.change!=='failed'&&school?.change!=='failed'&&system?.change!=='failed'?0:1,answer:{...answer,...(written?{machineFile:'written'}:{}),...(system?{reports:system}:{}),...(school?{courier:school}:{}),graphics,vcRuntime:vc,autostart:start,firewall:wall}};
}
if(require.main===module){
  main(process.argv.slice(2)).then(({exitCode,answer})=>{
    process.stdout.write(JSON.stringify(answer)+'\n');process.exitCode=exitCode;
  },()=>{process.stdout.write(JSON.stringify({ok:false,step:'unexpected',code:'SETUP_FAILED',done:{}})+'\n');process.exitCode=1;});
}
module.exports={main,PAIR_LINE};
