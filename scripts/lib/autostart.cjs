'use strict';
// Q-059: start PiRaiders when the stadium PC's user signs in.
//
// A shortcut named PiRaiders (PiRaiders.lnk) in the signed-in user's Startup
// folder (%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup) runs this
// extracted folder's Launch-PiRaiders.cmd --at-sign-in, minimized, in that
// folder (an already-running PiRaiders makes that launch end without a key wait). No
// administrator, no service, no scheduled task: Windows lists it in Task
// Manager › Startup apps, where it can be turned off. What starts is the same
// launcher as a double-click; a second launch while the app runs is refused
// by the launcher's own port check (APP_PORT_BUSY) before anything starts.
//
// States: 'on' (the shortcut runs this folder's launcher), 'off' (no
// shortcut), 'moved' (a PiRaiders shortcut that runs another folder's
// launcher, e.g. an older extraction), 'unknown' (not Windows, no usable
// Startup folder, or a shortcut that cannot be read). Setup asks once
// (interactive console only; no answer in 5 minutes is no) or sets it with
// --autostart on|off; Diagnose reports the state and never changes it.
//
// The shortcut is written and read by Windows' own WScript.Shell through
// the system PowerShell, with a fixed, argument-free script: the paths enter
// only as environment values, so spaces, Unicode and '!' in them are data,
// never script text. The answer comes back as base64 of UTF-8 JSON.
// Answers are fixed words and codes only: no path, user or PC name.
const fs=require('node:fs/promises'),path=require('node:path'),{execFile}=require('node:child_process');
const {defaultAsk}=require('./vc-runtime.cjs');

const SHORTCUT='PiRaiders.lnk',LAUNCHER='Launch-PiRaiders.cmd';
const STATES=Object.freeze(['on','off','moved','unknown']);
const CHANGES=Object.freeze(['not-asked','declined','unchanged','added','replaced','removed','failed']);
// The two codes Setup can print on the console (OPERATOR-CHECKLIST.md › 4a).
const CODES=Object.freeze(['AUTOSTART_FAILED','AUTOSTART_UNAVAILABLE']);
const PROMPT='Start PiRaiders when you sign in to this PC? (Y/N) ';
const ON_LINE='Start at sign-in is on: PiRaiders starts when you sign in to this PC. To turn it off: Task Manager > Startup apps, or Setup-PiRaiders.cmd --autostart off.';
const OFF_LINE='Start at sign-in is off.';
const FAILED_LINE=CODES[0]+': the Startup shortcut could not be changed. Run Setup-PiRaiders.cmd --autostart on (or off) again; if it repeats, keep this line and report it.';
const UNAVAILABLE_LINE=CODES[1]+': this PC has no Startup folder Setup can use. Start PiRaiders with Launch-PiRaiders.cmd.';
// The one fixed argument the shortcut passes to the launcher.
const ARGUMENTS='--at-sign-in';
const WINDOW_MINIMIZED=7,SHELL_TIMEOUT_MS=30000;
function fail(code){throw Object.assign(Error(code),{code});}
const frozen=value=>Object.freeze(value);

// The signed-in user's Startup folder, from APPDATA (Windows only); null otherwise.
function startupFolder({platform=process.platform,env=process.env}={}){
  if(platform!=='win32')return null;
  const appData=env&&env.APPDATA;
  if(typeof appData!=='string'||!/^[A-Za-z]:\\/.test(appData)||!path.win32.isAbsolute(appData))return null;
  return path.win32.join(appData,'Microsoft','Windows','Start Menu','Programs','Startup');
}
// The launcher the shortcut runs: the extracted root's Launch-PiRaiders.cmd, beside app/.
function launcherFor(appRoot){
  if(typeof appRoot!=='string'||!path.isAbsolute(appRoot))fail('AUTOSTART_OPTIONS_INVALID');
  const root=path.dirname(path.resolve(appRoot));
  return frozen({target:path.join(root,LAUNCHER),directory:root});
}
// Windows compares paths without case; a trailing separator or a '.' segment
// does not make another folder.
function same(a,b,platform){
  if(typeof a!=='string'||typeof b!=='string'||!a||!b)return false;
  const p=platform==='win32'?path.win32:path;
  const norm=v=>{const n=p.normalize(v).replace(/[\\/]+$/,'');return platform==='win32'?n.toLowerCase():n;};
  return norm(a)===norm(b);
}

// The fixed script: write (when asked), then read back the shortcut.
const SCRIPT=["$ErrorActionPreference='Stop'",
  '$w=New-Object -ComObject WScript.Shell',
  "if($env:PIRAIDERS_SHORTCUT_ACTION -eq 'write'){",
  '$s=$w.CreateShortcut($env:PIRAIDERS_SHORTCUT_FILE)',
  '$s.TargetPath=$env:PIRAIDERS_SHORTCUT_TARGET',
  '$s.WorkingDirectory=$env:PIRAIDERS_SHORTCUT_DIRECTORY',
  "$s.Arguments='--at-sign-in'",
  '$s.WindowStyle='+WINDOW_MINIMIZED,
  "$s.Description='PiRaiders'",
  '$s.Save()}',
  '$r=$w.CreateShortcut($env:PIRAIDERS_SHORTCUT_FILE)',
  '$j=@{target=[string]$r.TargetPath;directory=[string]$r.WorkingDirectory;arguments=[string]$r.Arguments;windowStyle=[int]$r.WindowStyle}|ConvertTo-Json -Compress',
  '[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j)))'].join('; ');

// The real shortcut shell (Windows): read(file) and write(file, link) both
// answer {target, directory, arguments, windowStyle} as Windows reads it back.
function windowsShortcutShell({systemRoot=process.env.SystemRoot,run=execFile}={}){
  const powershell=()=>{
    if(typeof systemRoot!=='string'||!/^[A-Za-z]:\\/.test(systemRoot))fail('AUTOSTART_SHELL_UNAVAILABLE');
    return path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  };
  const call=(action,file,link={})=>new Promise((resolve,reject)=>{
    let exe;try{exe=powershell();}catch(error){reject(error);return;}
    const env={...process.env,PIRAIDERS_SHORTCUT_ACTION:action,PIRAIDERS_SHORTCUT_FILE:file,
      PIRAIDERS_SHORTCUT_TARGET:link.target||'',PIRAIDERS_SHORTCUT_DIRECTORY:link.directory||''};
    try{
      run(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',SCRIPT],{env,windowsHide:true,shell:false,timeout:SHELL_TIMEOUT_MS,maxBuffer:65536,encoding:'utf8'},(error,stdout)=>{
        if(error){reject(Object.assign(Error('AUTOSTART_SHELL_FAILED'),{code:'AUTOSTART_SHELL_FAILED'}));return;}
        try{
          const value=JSON.parse(Buffer.from(String(stdout).trim(),'base64').toString('utf8'));
          if(!value||typeof value!=='object'||typeof value.target!=='string'||typeof value.directory!=='string')throw Error('shape');
          resolve(frozen({target:value.target,directory:value.directory,arguments:typeof value.arguments==='string'?value.arguments:'',windowStyle:Number.isInteger(value.windowStyle)?value.windowStyle:null}));
        }catch{reject(Object.assign(Error('AUTOSTART_SHELL_FAILED'),{code:'AUTOSTART_SHELL_FAILED'}));}
      });
    }catch{reject(Object.assign(Error('AUTOSTART_SHELL_FAILED'),{code:'AUTOSTART_SHELL_FAILED'}));}
  });
  return frozen({read:file=>call('read',file),write:(file,link)=>call('write',file,link)});
}

// Where this PC's shortcut lives and how it is read; null folder = unknown.
function context({appRoot,startupDir,shell,platform=process.platform,env=process.env,systemRoot}={}){
  const folder=startupDir===undefined?startupFolder({platform,env}):startupDir;
  const pathPlatform=startupDir===undefined?platform:process.platform;
  return{launcher:launcherFor(appRoot),folder:typeof folder==='string'&&folder?folder:null,
    shell:shell??windowsShortcutShell({systemRoot}),platform:pathPlatform};
}

// {state} as Diagnose prints it. Reads only.
async function readState(ctx){
  if(!ctx.folder)return'unknown';
  const file=path.join(ctx.folder,SHORTCUT);
  let info;
  try{info=await fs.lstat(file);}catch(error){return error&&error.code==='ENOENT'?'off':'unknown';}
  if(!info.isFile())return'unknown';
  let link;try{link=await ctx.shell.read(file);}catch{return'unknown';}
  return same(link.target,ctx.launcher.target,ctx.platform)&&same(link.directory,ctx.launcher.directory,ctx.platform)&&link.arguments===ARGUMENTS?'on':'moved';
}
async function autostartReport(options={}){
  try{return frozen({state:await readState(context(options))});}catch{return frozen({state:'unknown'});}
}

async function turnOn(ctx){
  try{const info=await fs.lstat(ctx.launcher.target);if(!info.isFile())return false;}catch{return false;}
  const file=path.join(ctx.folder,SHORTCUT);
  try{
    await fs.mkdir(ctx.folder,{recursive:true});
    try{if(!(await fs.lstat(file)).isFile())return false;}catch(error){if(!error||error.code!=='ENOENT')return false;}
    await ctx.shell.write(file,{target:ctx.launcher.target,directory:ctx.launcher.directory});
  }catch{return false;}
  return(await readState(ctx))==='on';
}
async function turnOff(ctx){
  const file=path.join(ctx.folder,SHORTCUT);
  try{const info=await fs.lstat(file);if(!info.isFile())return false;await fs.unlink(file);}
  catch(error){if(!error||error.code!=='ENOENT')return false;}
  return(await readState(ctx))==='off';
}

// What Setup prints: {state, change}. request is 'on', 'off' or null (ask
// when interactive and not already on; never with ask=false, --pin-offline).
// change: 'not-asked' (non-interactive, already unknown, or --pin-offline),
// 'declined', 'unchanged', 'added', 'replaced' (a moved shortcut now runs
// this folder's launcher), 'removed' or 'failed'. notice(line) gets one plain
// console line (stderr), never a path.
async function autostartSetup({request=null,interactive=true,ask=()=>defaultAsk({prompt:PROMPT}),notice=line=>process.stderr.write(line+'\n'),...options}={}){
  if(request!==null&&request!=='on'&&request!=='off')fail('AUTOSTART_OPTIONS_INVALID');
  let ctx;try{ctx=context(options);}catch{return frozen({state:'unknown',change:request===null?'not-asked':'failed'});}
  const before=await readState(ctx);
  const answer=(change,state=before)=>frozen({state,change});
  let wanted=request;
  if(wanted===null){
    if(before==='on')return answer('unchanged');
    if(!interactive||before==='unknown')return answer('not-asked');
    let yes;try{yes=await ask();}catch{yes=null;}
    if(yes!==true)return answer(yes===false?'declined':'not-asked');
    wanted='on';
  }
  if(!ctx.folder){notice(UNAVAILABLE_LINE);return answer('failed');}
  if(wanted==='on'){
    if(before==='on'){notice(ON_LINE);return answer('unchanged');}
    const ok=await turnOn(ctx),after=await readState(ctx);
    if(!ok){notice(FAILED_LINE);return answer('failed',after);}
    notice(ON_LINE);return answer(before==='off'?'added':'replaced',after);
  }
  if(before==='off'){notice(OFF_LINE);return answer('unchanged');}
  const ok=await turnOff(ctx),after=await readState(ctx);
  if(!ok){notice(FAILED_LINE);return answer('failed',after);}
  notice(OFF_LINE);return answer('removed',after);
}

module.exports={CODES,ARGUMENTS,SHORTCUT,LAUNCHER,STATES,CHANGES,PROMPT,ON_LINE,OFF_LINE,FAILED_LINE,UNAVAILABLE_LINE,WINDOW_MINIMIZED,SCRIPT,
  startupFolder,launcherFor,windowsShortcutShell,autostartReport,autostartSetup};
