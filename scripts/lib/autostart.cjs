'use strict';
// Q-059: start PiRaiders when the stadium PC's user signs in.
//
// A shortcut named PiRaiders (PiRaiders.lnk) in the signed-in user's Startup
// folder (%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup) runs this
// extracted folder's icon program, app\build\windows\PiRaiders.Tray.exe
// --at-sign-in, in that folder (Q-135): no console window at sign-in, and an
// already-running PiRaiders makes that start end at once (the tray's own
// one-per-user rule, docs/design/TRAY_STATE.md). No
// administrator, no service, no scheduled task: Windows lists it in Task
// Manager › Startup apps, where it can be turned off. What starts is what a
// double-click on Launch-PiRaiders.cmd starts.
//
// States: 'on' (the shortcut runs this folder's icon program), 'off' (no
// shortcut), 'old' (Q-135: it runs this folder's Launch-PiRaiders.cmd, as
// Setup wrote it before the icon, so PiRaiders starts in a console window;
// Setup replaces it without asking again, the operator having said yes once),
// 'moved' (a PiRaiders shortcut that runs another folder's program or
// launcher, e.g. an older extraction), 'unknown' (not Windows, no usable
// Startup folder, or a shortcut that cannot be read). Setup asks once
// (interactive console only; no answer in 5 minutes is no) or sets it with
// --autostart on|off; Diagnose reports the state and never changes it.
//
// The shortcut is written and read by the shell's own IShellLinkW through
// the system PowerShell, with a fixed, argument-free script: the paths enter
// only as environment values, so spaces, Unicode and '!' in them are data,
// never script text. The answer comes back as base64 of UTF-8 JSON.
// Answers are fixed words and codes only: no path, user or PC name.
const fs=require('node:fs/promises'),path=require('node:path'),{execFile}=require('node:child_process');
const {defaultAsk}=require('./vc-runtime.cjs');

const SHORTCUT='PiRaiders.lnk',LAUNCHER='Launch-PiRaiders.cmd';
// Q-135: what the shortcut runs, relative to the extracted root.
const TRAY=Object.freeze(['app','build','windows','PiRaiders.Tray.exe']);
const STATES=Object.freeze(['on','off','old','moved','unknown']);
const CHANGES=Object.freeze(['not-asked','declined','unchanged','added','replaced','removed','failed']);
// The two codes Setup can print on the console (OPERATOR-CHECKLIST.md › 4a).
const CODES=Object.freeze(['AUTOSTART_FAILED','AUTOSTART_UNAVAILABLE']);
const PROMPT='Start PiRaiders when you sign in to this PC? (Y/N) ';
const ON_LINE='Start at sign-in is on: PiRaiders starts when you sign in to this PC. To turn it off: Task Manager > Startup apps, or Setup-PiRaiders.cmd --autostart off.';
const OFF_LINE='Start at sign-in is off.';
const FAILED_LINE=CODES[0]+': the Startup shortcut could not be changed. Run Setup-PiRaiders.cmd --autostart on (or off) again; if it repeats, keep this line and report it.';
const UNAVAILABLE_LINE=CODES[1]+': this PC has no Startup folder Setup can use. Start PiRaiders with Launch-PiRaiders.cmd.';
// Q-135: Setup found this folder's old shortcut (to Launch-PiRaiders.cmd) and replaced it.
const OLD_LINE='Start at sign-in now starts the PiRaiders icon by the clock, not a Command Prompt window: the old shortcut to Launch-PiRaiders.cmd was replaced.';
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
// What the shortcut runs (Q-135): the extracted root's icon program
// (app\build\windows\PiRaiders.Tray.exe), in the extracted root.
function launcherFor(appRoot){
  if(typeof appRoot!=='string'||!path.isAbsolute(appRoot))fail('AUTOSTART_OPTIONS_INVALID');
  const root=path.dirname(path.resolve(appRoot));
  return frozen({target:path.join(root,...TRAY),directory:root});
}
// What the shortcut ran before Q-135: the extracted root's Launch-PiRaiders.cmd.
function oldLauncherFor(appRoot){
  const {directory}=launcherFor(appRoot);
  return frozen({target:path.join(directory,LAUNCHER),directory});
}
// Windows compares paths without case; a trailing separator or a '.' segment
// does not make another folder.
function same(a,b,platform){
  if(typeof a!=='string'||typeof b!=='string'||!a||!b)return false;
  const p=platform==='win32'?path.win32:path;
  const norm=v=>{const n=p.normalize(v).replace(/[\\/]+$/,'');return platform==='win32'?n.toLowerCase():n;};
  return norm(a)===norm(b);
}

// The fixed script: write (when asked), then read back the shortcut, through
// the shell's own IShellLinkW and IPersistFile (wide-character, so Unicode
// outside the ANSI code page is kept). The first version, through WScript.Shell,
// wrote nothing for this test's Unicode path on hosted Windows (PR #189; its
// error was not captured). Compiled by Add-Type from fixed C# text.
const SCRIPT=String.raw`$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
public static class PiRaidersShortcut {
  [ComImport, Guid("00021401-0000-0000-C000-000000000046")] class ShellLink {}
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
  interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder f, int c, IntPtr d, int flags);
    void GetIDList(out IntPtr p); void SetIDList(IntPtr p);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int c); void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string s);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int c); void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string s);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int c); void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string s);
    void GetHotkey(out short k); void SetHotkey(short k);
    void GetShowCmd(out int s); void SetShowCmd(int s);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int c, out int i); void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string s, int i);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string s, int r);
    void Resolve(IntPtr h, int f);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string s);
  }
  public static void Write(string file, string target, string dir) {
    IShellLinkW l = (IShellLinkW)new ShellLink();
    l.SetPath(target); l.SetWorkingDirectory(dir); l.SetArguments("--at-sign-in"); l.SetShowCmd(${WINDOW_MINIMIZED}); l.SetDescription("PiRaiders");
    ((IPersistFile)l).Save(file, true);
  }
  public static string[] Read(string file) {
    IShellLinkW l = (IShellLinkW)new ShellLink();
    ((IPersistFile)l).Load(file, 0);
    StringBuilder t = new StringBuilder(32768), d = new StringBuilder(32768), a = new StringBuilder(32768); int s;
    l.GetPath(t, t.Capacity, IntPtr.Zero, 4); l.GetWorkingDirectory(d, d.Capacity); l.GetArguments(a, a.Capacity); l.GetShowCmd(out s);
    return new string[] { t.ToString(), d.ToString(), a.ToString(), s.ToString() };
  }
}
'@
if($env:PIRAIDERS_SHORTCUT_ACTION -eq 'write'){ [PiRaidersShortcut]::Write($env:PIRAIDERS_SHORTCUT_FILE,$env:PIRAIDERS_SHORTCUT_TARGET,$env:PIRAIDERS_SHORTCUT_DIRECTORY) }
$r=[PiRaidersShortcut]::Read($env:PIRAIDERS_SHORTCUT_FILE)
$j=@{target=$r[0];directory=$r[1];arguments=$r[2];windowStyle=[int]$r[3]}|ConvertTo-Json -Compress
[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j)))`;
// Sent as -EncodedCommand (UTF-16LE base64 of the fixed script).
const ENCODED=Buffer.from(SCRIPT,'utf16le').toString('base64');

// The real shortcut shell (Windows): read(file) and write(file, link) both
// answer {target, directory, arguments, windowStyle} as Windows reads it back.
// A refusal's `detail` (PowerShell's error text, bounded) is for tests only;
// Setup never prints it.
function windowsShortcutShell({systemRoot=process.env.SystemRoot,run=execFile}={}){
  const powershell=()=>{
    if(typeof systemRoot!=='string'||!/^[A-Za-z]:\\/.test(systemRoot))fail('AUTOSTART_SHELL_UNAVAILABLE');
    return path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  };
  const refused=detail=>Object.assign(Error('AUTOSTART_SHELL_FAILED'),{code:'AUTOSTART_SHELL_FAILED',detail:String(detail||'').slice(0,2000)});
  const call=(action,file,link={})=>new Promise((resolve,reject)=>{
    let exe;try{exe=powershell();}catch(error){reject(error);return;}
    const env={...process.env,PIRAIDERS_SHORTCUT_ACTION:action,PIRAIDERS_SHORTCUT_FILE:file,
      PIRAIDERS_SHORTCUT_TARGET:link.target||'',PIRAIDERS_SHORTCUT_DIRECTORY:link.directory||''};
    try{
      run(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',ENCODED],{env,windowsHide:true,shell:false,timeout:SHELL_TIMEOUT_MS,maxBuffer:65536,encoding:'utf8'},(error,stdout,stderr)=>{
        if(error){reject(refused(stderr||error.message));return;}
        try{
          const value=JSON.parse(Buffer.from(String(stdout).trim(),'base64').toString('utf8'));
          if(!value||typeof value!=='object'||typeof value.target!=='string'||typeof value.directory!=='string')throw Error('shape');
          resolve(frozen({target:value.target,directory:value.directory,arguments:typeof value.arguments==='string'?value.arguments:'',windowStyle:Number.isInteger(value.windowStyle)?value.windowStyle:null}));
        }catch{reject(refused('ANSWER_UNREADABLE'));}
      });
    }catch(error){reject(refused(error&&error.message));}
  });
  return frozen({read:file=>call('read',file),write:(file,link)=>call('write',file,link)});
}

// Where this PC's shortcut lives and how it is read; null folder = unknown.
function context({appRoot,startupDir,shell,platform=process.platform,env=process.env,systemRoot}={}){
  const folder=startupDir===undefined?startupFolder({platform,env}):startupDir;
  const pathPlatform=startupDir===undefined?platform:process.platform;
  return{launcher:launcherFor(appRoot),old:oldLauncherFor(appRoot),folder:typeof folder==='string'&&folder?folder:null,
    shell:shell??windowsShortcutShell({systemRoot}),platform:pathPlatform};
}

// The same file by another spelling is the same file: a short (8.3) folder name
// such as RUNNER~1, which the shell expands when it reads a shortcut back (Q-135,
// the bench job's first run), or a link to the folder. A path that cannot be
// resolved (gone, or not a path) is compared as written.
async function real(value){
  if(typeof value!=='string'||!value)return value;
  try{return await fs.realpath(value);}catch{return value;}
}
// One file or folder, however each side is spelled (both resolved first).
async function sameFile(a,b,platform=process.platform){
  return same(await real(a),await real(b),platform);
}
// {state} as Diagnose prints it. Reads only.
async function readState(ctx){
  if(!ctx.folder)return'unknown';
  const file=path.join(ctx.folder,SHORTCUT);
  let info;
  try{info=await fs.lstat(file);}catch(error){return error&&error.code==='ENOENT'?'off':'unknown';}
  if(!info.isFile())return'unknown';
  let link;try{link=await ctx.shell.read(file);}catch{return'unknown';}
  const [target,directory,tray,old,root]=await Promise.all([link.target,link.directory,ctx.launcher.target,ctx.old.target,ctx.launcher.directory].map(real));
  const here=same(directory,root,ctx.platform);
  if(here&&same(target,tray,ctx.platform)&&link.arguments===ARGUMENTS)return'on';
  // This folder's launcher, whatever its arguments: the shortcut from before the icon.
  return here&&same(target,old,ctx.platform)?'old':'moved';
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
// 'declined', 'unchanged', 'added', 'replaced' (a moved or old shortcut now
// runs this folder's icon program; an old one is replaced without asking, and
// Setup says so in OLD_LINE), 'removed' or 'failed'. notice(line) gets one plain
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
    if(before==='old'){
      if(!ctx.folder)return answer('not-asked');
      const ok=await turnOn(ctx),after=await readState(ctx);
      if(!ok){notice(FAILED_LINE);return answer('failed',after);}
      notice(OLD_LINE);return answer('replaced',after);
    }
    let yes;try{yes=await ask();}catch{yes=null;}
    if(yes!==true)return answer(yes===false?'declined':'not-asked');
    wanted='on';
  }
  if(!ctx.folder){notice(UNAVAILABLE_LINE);return answer('failed');}
  if(wanted==='on'){
    if(before==='on'){notice(ON_LINE);return answer('unchanged');}
    const ok=await turnOn(ctx),after=await readState(ctx);
    if(!ok){notice(FAILED_LINE);return answer('failed',after);}
    notice(before==='old'?OLD_LINE:ON_LINE);return answer(before==='off'?'added':'replaced',after);
  }
  if(before==='off'){notice(OFF_LINE);return answer('unchanged');}
  const ok=await turnOff(ctx),after=await readState(ctx);
  if(!ok){notice(FAILED_LINE);return answer('failed',after);}
  notice(OFF_LINE);return answer('removed',after);
}

module.exports={CODES,ARGUMENTS,SHORTCUT,LAUNCHER,TRAY,STATES,CHANGES,PROMPT,ON_LINE,OFF_LINE,OLD_LINE,FAILED_LINE,UNAVAILABLE_LINE,WINDOW_MINIMIZED,SCRIPT,ENCODED,
  startupFolder,launcherFor,oldLauncherFor,windowsShortcutShell,autostartReport,autostartSetup,sameFile};
