'use strict';
// Q-039: the root .cmd entries wait for a key only when they were started by
// a double-click. The steps the Windows entries job checks on a fresh
// extraction (no machine file yet), kept apart from the Windows script
// (scripts/smoke-windows-entries.cjs) so Linux tests run the same checks.
//
// `runForm(form, name)` starts one root entry without arguments and answers
// {exitCode, stdout}. Its stdin is the null device, so a wait that should not
// be there ends at once and shows as the sentence instead of hanging. Forms:
//   double-click           cmd.exe /c ""<entry>" ", as Explorer starts it
//   double-click-no-pause  the same with PIRAIDERS_NO_PAUSE=1
//   powershell             & <entry> in Windows PowerShell
//   node-shell             cmd.exe /d /s /c ""<entry>"", Node's shell form
//   console                typed into a cmd.exe console: "<entry>"
// `CI` is unset in every form, so the entries' own detection is what is
// tested, not the CI guard. Only fixed words, codes and counts are kept.
// Hosted Windows CI only: not Explorer itself, not the stadium PC.

const PAUSE_LINE='Press any key to close this window.';
const CONFIG_MISSING='Application configuration is missing. Read README-WINDOWS.md before starting.';
// Q-077: Setup without arguments writes a missing machine file itself; on a
// runner with no Google Drive exchange folder and no console to answer, it
// finds none and refuses with its code (exit 1), writing nothing.
const SETUP_NOT_FOUND='{"ok":false,"step":"machine-file","code":"MACHINE_FILE_EXCHANGE_NOT_FOUND","done":{}}';
const FORMS=['double-click','double-click-no-pause','powershell','node-shell','console'];
// Fresh extraction: Verify passes, Launch and Diagnose refuse with the
// machine file's sentence and exit 2 (the owner's Launch case); Setup looks
// for the exchange folder to write it (Q-077) and refuses with exit 1.
const CASES=[
  // Verify's one line (scripts/piraiders-verify-bundle.cjs).
  {name:'Verify-PiRaiders.cmd',exitCode:0,line:/^\{"ok":true,"code":"BUNDLE_VERIFIED","files":\d+\}$/,token:'{"ok":true,"code":"BUNDLE_VERIFIED","files":'},
  {name:'Launch-PiRaiders.cmd',exitCode:2,line:CONFIG_MISSING,token:CONFIG_MISSING},
  {name:'Setup-PiRaiders.cmd',exitCode:1,line:SETUP_NOT_FOUND,token:SETUP_NOT_FOUND},
  {name:'Diagnose-PiRaiders.cmd',exitCode:2,line:CONFIG_MISSING,token:CONFIG_MISSING}
];

function fail(code,extra){throw Object.assign(Error(code),{code},extra);}
const lines=text=>String(text||'').split(/\r?\n/).map(l=>l.trimEnd()).filter(Boolean);
const has=(all,line)=>all.some(l=>typeof line==='string'?l===line:line.test(l));

// The console of one run: whether it ended on the sentence, and its lines
// without it. A sentence anywhere else is not the entry's wait.
function splitPause(stdout){
  const all=lines(stdout);
  const paused=all.at(-1)===PAUSE_LINE;
  return{paused,lines:paused?all.slice(0,-1):all,stray:all.slice(0,paused?-1:undefined).includes(PAUSE_LINE)};
}

async function proveEntryWindows({runForm}){
  if(typeof runForm!=='function')fail('PROOF_OPTIONS_INVALID');
  const results=[];
  for(const c of CASES){
    const seen={};
    for(const form of FORMS){
      const r=await runForm(form,c.name);
      const out=splitPause(r.stdout),exitCode=Number.isInteger(r.exitCode)?r.exitCode:null;
      const at={entry:c.name,form,exitCode};
      if(exitCode!==c.exitCode)fail('ENTRY_EXIT_UNEXPECTED',at);
      // A typed console mixes cmd's own text into the lines (job 141568333593):
      // there the entry's words need only be in it and the sentence nowhere.
      if(form==='console'){
        const text=String(r.stdout||'');
        if(!text.includes(c.token))fail('ENTRY_OUTPUT_UNEXPECTED',at);
        if(text.includes(PAUSE_LINE))fail('ENTRY_WAITED',at);
        continue;
      }
      if(out.stray)fail('ENTRY_PAUSE_LINE_MISPLACED',at);
      if(!has(out.lines,c.line))fail('ENTRY_OUTPUT_UNEXPECTED',at);
      const shouldWait=form==='double-click';
      if(shouldWait&&!out.paused)fail('ENTRY_DID_NOT_WAIT',at);
      if(!shouldWait&&out.paused)fail('ENTRY_WAITED',at);
      seen[form]=out.lines;
    }
    // Apart from the wait, the double-click prints what the other forms print.
    const expected=JSON.stringify(seen['double-click']);
    for(const form of FORMS)if(form in seen&&JSON.stringify(seen[form])!==expected)fail('ENTRY_OUTPUT_DIFFERS',{entry:c.name,form});
    results.push({entry:c.name,exitCode:c.exitCode,waited:['double-click'],noWait:FORMS.filter(f=>f!=='double-click')});
  }
  return{event:'windows-entry-window-proof',result:'PASS',pauseLine:PAUSE_LINE,ciUnset:true,entries:results,
    claims:'hosted Windows CI; Explorer\'s command line reproduced, not Explorer itself'};
}

module.exports={proveEntryWindows,splitPause,PAUSE_LINE,FORMS,CASES,CONFIG_MISSING,SETUP_NOT_FOUND};
