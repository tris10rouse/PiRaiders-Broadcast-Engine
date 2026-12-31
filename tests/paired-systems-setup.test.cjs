'use strict';
// Which playback system this PC is, by name (paired-systems.cjs, chooseReports, reports-section-setup.cjs), and a typed
// code that belongs to another one. Real setup command, loader and report writer on temporary folders; made-up systems.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {main,PAIR_LINE}=require('../scripts/piraiders-setup.cjs');
const {loadGameDayMachineConfig}=require('../scripts/lib/game-day-catalog.cjs');
const {createExchangeReportWriter}=require('../scripts/lib/exchange-report-writer.cjs');
const {encodePairingCode}=(()=>{const A='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';return{encodePairingCode:bytes=>{let bits='',out='';for(const b of bytes)bits+=b.toString(2).padStart(8,'0');
  for(let i=0;i<bits.length;i+=5)out+=A[parseInt(bits.slice(i,i+5).padEnd(5,'0'),2)];return out;}};})();
const mfs=require('../scripts/lib/machine-file-setup.cjs'),paired=require('../scripts/lib/paired-systems.cjs'),reports=require('../scripts/lib/reports-section-setup.cjs');
const {exchangeDocuments}=require('../scripts/exchange-activation-fixture.cjs');
const ROOT=path.resolve(__dirname,'..'),NDI='NDI Playback Engine';

function system(boardKey,name,{kind=NDI,keyId='k1'}={}){
  const installationId=crypto.randomUUID(),secret=crypto.randomBytes(32);
  return{secret,entry:{installationId,boardKey,name,kind,keyId,check:paired.checkOf(secret,installationId,keyId).toString('hex')}};
}
async function pc(t){
  const parent=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders paired setup ')));
  t.after(()=>fs.rm(parent,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const app=path.join(parent,'bundle','app'),exchange=path.join(parent,'G','My Drive','PiRaiders','AppData','PiRaiders Broadcast Exchange'),from=path.join(exchange,'From Engine');
  await fs.mkdir(path.join(app,'config'),{recursive:true});
  for(const name of ['piraiders-app.source.example.json','spx-app.example.json'])await fs.copyFile(path.join(ROOT,'packaging','windows',name),path.join(app,'config',name));
  for(const [relative,bytes] of exchangeDocuments().files){const file=path.join(exchange,'To Engine',...relative.split('/'));await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes);}
  const p={parent,app,exchange,from,file:path.join(app,'config','piraiders-app.json'),
    // What the Scheduler does when it pairs: the folders and the list.
    pair:async(systems,{folders=systems}={})=>{await fs.mkdir(from,{recursive:true});for(const s of folders)await fs.mkdir(path.join(from,s.entry.installationId),{recursive:true});
      await fs.writeFile(path.join(from,'paired.json'),JSON.stringify({contractVersion:'piraiders-paired/1',systems:systems.map(s=>s.entry)}));},
    folder:s=>path.join(from,s.entry.installationId),
    machine:async()=>JSON.parse(await fs.readFile(p.file,'utf8'))};
  return p;
}
// answers: a line, or a function of what was shown (run first, so a pairing can happen while Setup waits).
async function setup(p,answers,{argv=[]}={}){
  const asked=[],shown=[],left=[...answers];
  const ask=async prompt=>{asked.push(prompt);const next=left.shift();return typeof next==='function'?next():next??null;};
  const r=await main(['--machine',p.file,...argv],{appRoot:p.app,nodeExecutable:process.execPath,notice:line=>shown.push(line),vcRuntime:{ask:async()=>null},autostart:{ask:async()=>null},
    machineFile:{driveRoots:[path.join(p.parent,'G')],ask},courier:{filesRoot:path.join(p.parent,'PiRaiders Files'),ask}});
  assert.equal(left.length,0,'every answer was asked for');
  return{...r,asked,shown};
}
const load=p=>loadGameDayMachineConfig(p.file,{appRoot:p.app,nodeExecutable:process.execPath});

test('Setup asks which playback system this PC is by its name, once: it has the reports folder and the logos of that one',async t=>{
  const p=await pc(t),a=system('BD0010','Arena board',{kind:'Daktronics Playback'}),b=system('BD0020','Big screen'),c=system('BD0021','Test PC');await p.pair([a,b,c]);
  const r=await setup(p,['2','Y']);
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));assert.deepEqual(r.asked,[mfs.SYSTEM_PROMPT,mfs.CONFIRM_PROMPT]);
  assert.ok(r.shown.includes('  1. Big screen')&&r.shown.includes('  2. Test PC')&&r.shown.includes('  Playback system: Test PC'));
  assert.equal(r.shown.some(line=>line.includes('Arena board')),false,'only Engines');
  const m=await p.machine();
  assert.deepEqual(m.source.reports,{folder:p.folder(c),stateDirectory:'private/reports'});assert.deepEqual(m.courier.boards,['BD0021']);
  for(const s of ['Test PC','BD0021',c.entry.installationId])assert.equal(JSON.stringify(r.answer).includes(s),false);
  await load(p);
});

test('one paired system is asked too: it may be another PC',async t=>{
  const p=await pc(t),a=system('BD0020','Big screen');await p.pair([a]);
  const r=await setup(p,['S','Y']);
  assert.equal(r.exitCode,0);assert.ok(r.shown.includes(mfs.REPORTS_OFF_LINE));assert.equal((await p.machine()).source.reports,undefined);
});

test('Setup before Pair…: it waits, looks again on Enter, and takes the system once Drive has brought its folder',async t=>{
  const p=await pc(t),a=system('BD0020','Big screen');
  const r=await setup(p,['',async()=>{await p.pair([a],{folders:[]});return'';},'1','7',async()=>{await p.pair([a]);return'1';},'Y']);
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));
  assert.deepEqual(r.asked,[mfs.LOOK_PROMPT,mfs.LOOK_PROMPT,mfs.SYSTEM_PROMPT,mfs.SYSTEM_PROMPT,mfs.SYSTEM_PROMPT,mfs.CONFIRM_PROMPT]);
  assert.ok(r.shown.includes(mfs.NOT_PAIRED_LINE)&&r.shown.includes(mfs.NOT_COPIED_LINE));
  assert.equal((await p.machine()).source.reports.folder,p.folder(a));
});

test('a machine file written without reports gets them when Setup runs again after Pair…, and nothing else changes',async t=>{
  const p=await pc(t);await setup(p,['S','Y']);
  const before=await p.machine();before.output={...before.output,name:'By hand'};await fs.writeFile(p.file,JSON.stringify(before,null,2).split('\n').join('\r\n'));
  const a=system('BD0020','Big screen');await p.pair([a]);
  const r=await setup(p,['1']);
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));assert.deepEqual({...r.answer.reports},{state:'on',change:'changed',code:null});
  assert.equal(r.shown.at(-1),PAIR_LINE,'the code is what is left to do');
  assert.ok(r.shown.some(line=>line.includes('set up as Big screen.')&&line.includes(reports.RESTART_LINE)));
  const {courier,...m}=await p.machine();assert.deepEqual(courier.boards,['BD0020']);
  assert.deepEqual(m,{...before,source:{...before.source,reports:{folder:p.folder(a),stateDirectory:'private/reports'}}});
  assert.equal((await fs.readFile(p.file,'utf8')).includes('\r\n'),true);
  // Again: it is the only one and it is this PC, so nothing is asked.
  const file=await fs.readFile(p.file),again=await setup(p,[]);
  assert.deepEqual({...again.answer.reports},{state:'on',change:'not-asked',code:null});assert.deepEqual(await fs.readFile(p.file),file);
});

test('the wrong one chosen: Setup again changes the folder and its logos, with a pairing of its own; Enter changes nothing',async t=>{
  const p=await pc(t),a=system('BD0020','Big screen'),b=system('BD0021','Test PC');await p.pair([a,b]);
  await setup(p,['1','Y']);
  const state=path.join(p.app,'private','reports');await fs.mkdir(state,{recursive:true});
  await fs.writeFile(path.join(state,'pairing.json'),JSON.stringify({keyId:'k1',secret:a.secret.toString('hex')}));
  const file=await fs.readFile(p.file),kept=await setup(p,['']);
  assert.deepEqual(kept.asked,[mfs.KEEP_PROMPT]);assert.ok(kept.shown.includes('  1. Big screen (this PC now)'));
  assert.equal(kept.answer.reports.change,'kept');assert.deepEqual(await fs.readFile(p.file),file);
  const none=await setup(p,[null]);assert.equal(none.answer.reports.change,'kept','nobody there');
  const r=await setup(p,['2']);assert.equal(r.exitCode,0);
  const m=await p.machine();assert.deepEqual(m.courier.boards,['BD0021']);
  assert.deepEqual(m.source.reports,{folder:p.folder(b),stateDirectory:'private/reports-'+b.entry.installationId.slice(0,8)});
  await setup(p,['1']);assert.equal((await p.machine()).source.reports.stateDirectory,'private/reports','back to the one whose key is there');
  for(const flag of [['--pin-offline'],['--autostart','off'],['--firewall','off']])assert.deepEqual((await setup(p,[],{argv:flag})).asked,[]);
});

test('Setup again never takes a folder without the list, and asks nobody twice; a system that is gone from it gives its logos over',async t=>{
  const p=await pc(t),a=system('BD0020','Big screen'),b=system('BD0021','Test PC');await setup(p,['S','Y']);
  await p.pair([a]);await fs.rm(path.join(p.from,'paired.json'));
  const file=await fs.readFile(p.file),alone=await setup(p,[null]);
  assert.deepEqual([alone.exitCode,alone.answer.reports.change,alone.asked],[0,'kept',[mfs.LOOK_PROMPT]]);assert.deepEqual(await fs.readFile(p.file),file);
  await p.pair([a,b]);assert.equal((await setup(p,[null])).exitCode,0);
  await setup(p,['1']);assert.deepEqual((await p.machine()).courier.boards,['BD0020']);
  await p.pair([b]);await setup(p,['1']);
  const m=await p.machine();assert.equal(m.source.reports.folder,p.folder(b));assert.deepEqual(m.courier.boards,['BD0021']);
});

test('a list that is damaged, unknown or missing decides nothing: Setup lists folders as before',async t=>{
  const p=await pc(t),a=system('BD0020','Big screen'),b=system('BD0021','Test PC');await p.pair([a,b]);
  const list=path.join(p.from,'paired.json'),good=JSON.parse(await fs.readFile(list,'utf8'));
  assert.equal((await paired.readPairedSystems(p.from)).length,2);
  const wrong=change=>{const v=structuredClone(good);change(v);return JSON.stringify(v);};
  for(const text of ['{',wrong(v=>{v.contractVersion='piraiders-paired/2';}),wrong(v=>{v.systems[0].name='';}),wrong(v=>{v.systems[0].name='a\u0007';}),wrong(v=>{v.systems[0].check='x';}),
    wrong(v=>{v.systems[1].installationId=v.systems[0].installationId;}),wrong(v=>{v.systems[0].installationId='../up';}),wrong(v=>{v.systems={};}),wrong(v=>{v.systems[0].check=[v.systems[0].check];}),wrong(v=>{v.systems[0].keyId=['k1'];})]){
    await fs.writeFile(list,text);assert.equal(await paired.readPairedSystems(p.from),null,text.slice(0,80));}
  const r=await setup(p,['1','Y']);
  assert.equal((await p.machine()).source.reports.folder,path.join(p.from,[a,b].map(s=>s.entry.installationId).sort()[0]));assert.equal(r.answer.machineFile,'written');
});

test('a code made for another playback system is refused and the pairing there is stays; any other code pairs as before',async t=>{
  const p=await pc(t),a=system('BD0020','Big screen'),b=system('BD0021','Test PC',{keyId:'k3'});await p.pair([a,b]);
  const stateDirectory=path.join(p.parent,'state'),writer=createExchangeReportWriter({folder:p.folder(a),stateDirectory,feedId:crypto.randomUUID(),epoch:1,engineVersion:'1.4.1'});
  t.after(()=>writer.close());
  const code=s=>({keyId:s.entry.keyId,code:encodePairingCode(s.secret)}),saved=async()=>JSON.parse(await fs.readFile(path.join(stateDirectory,'pairing.json'),'utf8')).secret;
  assert.deepEqual({...await writer.pair(code(b))},{ok:false,code:'REPORT_PAIRING_CODE_OTHER'});assert.equal((await writer.status()).paired,false);
  assert.equal((await writer.pair(code(a))).ok,true);assert.equal(await saved(),a.secret.toString('hex'));
  assert.equal((await writer.pair(code(b))).code,'REPORT_PAIRING_CODE_OTHER');assert.equal(await saved(),a.secret.toString('hex'));
  const old=system('BD0021','Test PC',{keyId:'k2'}),bs=createExchangeReportWriter({folder:p.folder(b),stateDirectory:path.join(p.parent,'state b'),feedId:crypto.randomUUID(),epoch:1,engineVersion:'1.4.1'});t.after(()=>bs.close());
  assert.equal((await bs.pair(code(old))).code,'REPORT_PAIRING_CODE_INVALID','its code from before Pair again…');
  assert.equal((await bs.pair({...code(old),keyId:'k4'})).ok,true,'a newer one than the list has');
  const unknown=system('BD0022','New');assert.equal((await writer.pair(code(unknown))).ok,true,'the list may be behind');
  await fs.rm(path.join(p.from,'paired.json'));assert.equal((await writer.pair(code(b))).ok,true,'no list: as before');
});

// The Scheduler makes this same value (its docs/engine/R-176-engine-contract.md 8.2, tests/paired.test.cjs).
test('the check is the contract\'s: HMAC-SHA256 with the key over the version, the installation and the key number',()=>{
  const secret=Buffer.from(Array.from({length:32},(_,i)=>i)),id='0b9d6f1e-2c4a-4e8b-9f3d-7a6c5b4e3d21';
  assert.equal(paired.checkOf(secret,id,'k1').toString('hex'),crypto.createHmac('sha256',secret).update('piraiders-paired/1:'+id+':k1').digest('hex'));
});
