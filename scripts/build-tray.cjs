#!/usr/bin/env node
'use strict';
// Q-134: builds the tray program (native/windows/Tray.cs), the icon by the
// clock that starts the app with no console window, as a Windows program
// (/target:winexe: no console of its own) with the installed .NET Framework
// compiler, as the job host is built. The Windows bundle ships it as
// app/build/windows/PiRaiders.Tray.exe.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'build','windows','PiRaiders.Tray.exe');
function frameworkCompiler(){
  if(process.platform!=='win32')throw Error('The tray program builds only on Windows');
  const windows=process.env.SystemRoot||process.env.WINDIR;
  if(!windows||!path.isAbsolute(windows))throw Error('Windows system directory unavailable');
  const compiler=['Framework64','Framework'].map(part=>path.join(windows,'Microsoft.NET',part,'v4.0.30319','csc.exe')).find(file=>fs.existsSync(file));
  if(!compiler)throw Error('Installed Framework compiler unavailable');
  return compiler;
}
// Compiles the tracked source to `file` (used by the build and the Windows test).
function compileTray(file){
  execFileSync(frameworkCompiler(),['/nologo','/target:winexe','/platform:anycpu','/optimize+','/debug-','/warn:4',
    '/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/out:'+file,path.join(root,'native','windows','Tray.cs')],
  {cwd:root,stdio:'inherit',shell:false,windowsHide:true,timeout:60000});
  if(!fs.statSync(file).isFile())throw Error('Compiler produced no tray program');
  return file;
}
function buildTray(){
  frameworkCompiler();
  fs.mkdirSync(path.dirname(output),{recursive:true});
  // A failed build must not leave an old binary looking fresh.
  fs.rmSync(output,{force:true});
  const temporary=path.join(path.dirname(output),'PiRaiders.Tray.'+process.pid+'.exe');
  try{
    compileTray(temporary);
    fs.renameSync(temporary,output);console.log('Built the tray program: '+path.relative(root,output));return output;
  }finally{fs.rmSync(temporary,{force:true});}
}
if(require.main===module){try{buildTray();}catch(error){console.error('Tray program build failed: '+error.message);process.exitCode=1;}}
module.exports={buildTray,compileTray,output};
