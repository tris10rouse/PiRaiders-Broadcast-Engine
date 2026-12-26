#!/usr/bin/env node
'use strict';
// Builds the program that shows Game Day what the outputs send (native/windows/LivePictures.cs), with the installed
// .NET Framework compiler, as JobHost is built. x64, as the NDI library it loads.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'build','windows','PiRaiders.LivePictures.exe');
function buildLivePictures(){
  if(process.platform!=='win32')throw Error('Live pictures build only on Windows');
  const windows=process.env.SystemRoot||process.env.WINDIR;
  if(!windows||!path.isAbsolute(windows))throw Error('Windows system directory unavailable');
  const compiler=['Framework64','Framework'].map(part=>path.join(windows,'Microsoft.NET',part,'v4.0.30319','csc.exe')).find(file=>fs.existsSync(file));
  if(!compiler)throw Error('Installed Framework compiler unavailable');
  fs.mkdirSync(path.dirname(output),{recursive:true});
  // A failed build must not leave an old binary looking fresh.
  fs.rmSync(output,{force:true});
  const temporary=path.join(path.dirname(output),'PiRaiders.LivePictures.'+process.pid+'.exe');
  try{
    execFileSync(compiler,['/nologo','/target:exe','/platform:x64','/optimize+','/debug-','/warn:4','/reference:System.Drawing.dll','/out:'+temporary,path.join(root,'native','windows','LivePictures.cs')],{cwd:root,stdio:'inherit',shell:false,windowsHide:true,timeout:60000});
    if(!fs.statSync(temporary).isFile())throw Error('Compiler produced no live pictures program');
    fs.renameSync(temporary,output);console.log('Built the live pictures program: '+path.relative(root,output));return output;
  }finally{fs.rmSync(temporary,{force:true});}
}
if(require.main===module){try{buildLivePictures();}catch(error){console.error('Live pictures build failed: '+error.message);process.exitCode=1;}}
module.exports={buildLivePictures,output};
