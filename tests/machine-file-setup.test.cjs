'use strict';
// Q-077: Setup writes the machine file itself when it is missing. Real setup
// command, loader, safe read, journal and approval store on temporary folders;
// injected drive roots and an injected console. Synthetic exchange documents.
// The last test runs on Windows only: a real drive letter (subst) found by the
// default drive search, as Google Drive for desktop has one.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),fsSync=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {main}=require('../scripts/piraiders-setup.cjs');
const {loadGameDayMachineConfig}=require('../scripts/lib/game-day-catalog.cjs');
const mfs=require('../scripts/lib/machine-file-setup.cjs');
const {exchangeDocuments}=require('../scripts/exchange-activation-fixture.cjs');
const ROOT=path.resolve(__dirname,'..');
const UUID4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function tempRoot(t){const parent=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders machine file ')));
  t.after(()=>fs.rm(parent,{recursive:true,force:true,maxRetries:10,retryDelay:100}));return parent;}
// An extracted app/ with only the shipped examples in app/config.
async function appRoot(parent){
  const app=path.join(parent,'app');await fs.mkdir(path.join(app,'config'),{recursive:true});
  for(const name of ['piraiders-app.source.example.json','spx-app.example.json','piraiders-app.example.json'])
    await fs.copyFile(path.join(ROOT,'packaging','windows',name),path.join(app,'config',name));
  return app;
}
// One "drive": <root>/My Drive/PiRaiders Broadcast Exchange/To Engine with the synthetic feed,
// and From Engine/<leaf> for each leaf named.
async function drive(parent,name,{leaves=[],feed=true,docs=exchangeDocuments(),own=false,appData=false,toBoards=false}={}){
  const root=path.join(parent,name),exchange=path.join(root,'My Drive',...(own?['PiRaiders']:[]),...(appData?['AppData']:[]),'PiRaiders Broadcast Exchange'),toEngine=path.join(exchange,'To Engine');
  if(toBoards)await fs.mkdir(path.join(exchange,'To Boards'),{recursive:true});
  for(const [relative,bytes] of docs.files){if(!feed&&relative==='feed.json')continue;
    const file=path.join(toEngine,...relative.split('/'));await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes);}
  await fs.mkdir(toEngine,{recursive:true});
  for(const leaf of leaves)await fs.mkdir(path.join(exchange,'From Engine',leaf),{recursive:true});
  return{root,exchange,toEngine,binding:docs.binding};
}
// A console that answers in order and records what it was asked and shown.
function console_(answers){
  const asked=[],shown=[];
  return{asked,shown,ask:async prompt=>{asked.push(prompt);return answers.length?answers.shift():null;},notice:line=>shown.push(line)};
}
async function run(app,{roots=[],answers=[],argv,extra={}}={}){
  const c=console_([...answers]),file=path.join(app,'config','piraiders-app.json'),ask=extra.ask||c.ask;
  // No playback system paired yet is a question of its own (tests/paired-systems-setup.test.cjs); here it is passed.
  const r=await main(argv||['--machine',file],{appRoot:app,nodeExecutable:process.execPath,notice:c.notice,
    vcRuntime:{ask:async()=>null},autostart:{ask:async()=>null},machineFile:{driveRoots:roots,...extra,ask:async prompt=>prompt===mfs.LOOK_PROMPT?'S':ask(prompt)}});
  return{...r,...c,file};
}
const exists=async p=>{try{await fs.lstat(p);return true;}catch{return false;}};
async function nothingWritten(app){
  assert.deepEqual((await fs.readdir(path.join(app,'config'))).sort(),['piraiders-app.example.json','piraiders-app.source.example.json','spx-app.example.json']);
  assert.deepEqual((await fs.readdir(app)).sort(),['config']);
}

test('one exchange folder found: after Y Setup writes the machine file, config.json and its folders, and carries on',async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent),d=await drive(parent,'G');
  const r=await run(app,{roots:[path.join(parent,'C'),d.root],answers:['Y']});
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));
  assert.equal(r.answer.machineFile,'written');
  assert.deepEqual({...r.answer.done},{machine:'checked',source:'direct',feed:'checked',journal:'initialized',approvals:'initialized'});
  assert.deepEqual(r.asked,[mfs.CONFIRM_PROMPT]);
  assert.ok(r.shown.includes('  Exchange folder: '+d.toEngine));
  assert.ok(r.shown.includes('  Feed id: '+d.binding.feedId));
  assert.ok(r.shown.includes('  Epoch: '+d.binding.epoch));
  assert.ok(r.shown.includes('  Reports folder: off'));
  assert.ok(r.shown.includes(mfs.REPORTS_OFF_LINE));
  const written=JSON.parse(await fs.readFile(r.file,'utf8')),example=JSON.parse(await fs.readFile(path.join(app,'config','piraiders-app.source.example.json'),'utf8'));
  assert.equal(written.mediaRoot,d.toEngine);assert.equal(written.source.expectedCanonicalRoot,d.toEngine);
  assert.deepEqual(written.source.binding,d.binding);
  assert.match(written.source.journalStoreId,UUID4);assert.match(written.source.approvalStoreId,UUID4);
  assert.notEqual(written.source.journalStoreId,written.source.approvalStoreId);
  assert.equal(Object.hasOwn(written.source,'reports'),false);
  assert.equal(Object.hasOwn(written,'remoteGameDay'),false);
  // Everything else is the example's.
  const rest=v=>({...v,mediaRoot:null,source:{...v.source,journalStoreId:null,approvalStoreId:null,expectedCanonicalRoot:null,binding:null}});
  assert.deepEqual(rest(written),rest(example));
  await loadGameDayMachineConfig(r.file,{appRoot:app,nodeExecutable:process.execPath});
  assert.deepEqual(await fs.readFile(path.join(app,'config.json')),await fs.readFile(path.join(app,'config','spx-app.example.json')));
  for(const dir of ['DATAROOT','LOG','events'])assert.ok((await fs.lstat(path.join(app,dir))).isDirectory(),dir);
  assert.deepEqual((await fs.readdir(path.join(app,'config'))).filter(n=>n.endsWith('.tmp')),[]);
  // The JSON answer never names a path or an id.
  const printed=JSON.stringify(r.answer);
  for(const secret of [parent,d.binding.feedId,written.source.journalStoreId,written.source.approvalStoreId])assert.equal(printed.includes(secret),false);
  // Run again: the file is there, nothing is asked and nothing changes.
  const before=await fs.readFile(r.file),spx=await fs.readFile(path.join(app,'config.json'));
  const again=await run(app,{roots:[d.root],extra:{ask:async()=>{throw Error('asked');}}});
  assert.equal(again.exitCode,0);assert.equal(Object.hasOwn(again.answer,'machineFile'),false);
  assert.deepEqual({...again.answer.done},{machine:'checked',source:'direct',feed:'checked',journal:'present',approvals:'present'});
  assert.deepEqual(await fs.readFile(r.file),before);assert.deepEqual(await fs.readFile(path.join(app,'config.json')),spx);
});

test('an existing machine file or config.json is never edited or replaced, and nothing is asked',async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent),d=await drive(parent,'G');
  const file=path.join(app,'config','piraiders-app.json');await fs.writeFile(file,'{"left":"as it is"}');
  const r=await run(app,{roots:[d.root],extra:{ask:async()=>{throw Error('asked');}}});
  assert.equal(r.exitCode,1);assert.equal(r.answer.code,'MACHINE_CONFIG_INVALID');
  assert.equal(await fs.readFile(file,'utf8'),'{"left":"as it is"}');
  assert.equal(await exists(path.join(app,'config.json')),false);
  // A config.json that is there stays as it is when the machine file is written.
  await fs.rm(file);await fs.writeFile(path.join(app,'config.json'),'{"general":{"port":5656}}');
  const w=await run(app,{roots:[d.root],answers:['y']});
  assert.equal(w.answer.machineFile,'written');
  assert.equal(await fs.readFile(path.join(app,'config.json'),'utf8'),'{"general":{"port":5656}}');
});

test('N, no answer or no console writes nothing',async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent),d=await drive(parent,'G');
  for(const answers of [['N'],[''],['yes please'],[]]){
    const r=await run(app,{roots:[d.root],answers});
    assert.equal(r.exitCode,1);assert.deepEqual(r.answer,{ok:false,step:'machine-file',code:'MACHINE_FILE_DECLINED',done:{}});
    await nothingWritten(app);
  }
  // The real console question: not a terminal here, so no answer, nothing written.
  const c=console_([]),file=path.join(app,'config','piraiders-app.json');
  const r=await main(['--machine',file],{appRoot:app,nodeExecutable:process.execPath,notice:c.notice,machineFile:{driveRoots:[d.root]}});
  assert.equal(r.answer.code,'MACHINE_FILE_DECLINED');await nothingWritten(app);
});

test('several exchange folders: a numbered list, the typed number is used; another answer writes nothing',async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent),one=await drive(parent,'F'),two=await drive(parent,'G');
  for(const answers of [['3'],['0'],['two'],[]]){
    const r=await run(app,{roots:[one.root,two.root],answers});
    assert.equal(r.answer.code,'MACHINE_FILE_NOT_CHOSEN');await nothingWritten(app);
  }
  const r=await run(app,{roots:[one.root,path.join(parent,'none'),two.root,two.root],answers:['2','Y']});
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));
  assert.ok(r.shown.includes('  1. '+one.toEngine)&&r.shown.includes('  2. '+two.toEngine));
  assert.equal(r.shown.filter(l=>/^ {2}\d+\. /.test(l)).length,2,'the same folder is listed once');
  assert.equal(JSON.parse(await fs.readFile(r.file,'utf8')).mediaRoot,two.toEngine);
});

test('none found: one plain line, then a pasted path (with Explorer\'s quotes) is used; Enter alone or a wrong path writes nothing',async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent),d=await drive(parent,'elsewhere');
  for(const answers of [[''],[],[path.join(parent,'nowhere')],['relative\\path']]){
    const r=await run(app,{roots:[path.join(parent,'C')],answers});
    assert.equal(r.answer.code,'MACHINE_FILE_EXCHANGE_NOT_FOUND');
    assert.ok(r.shown.includes(mfs.NOT_FOUND_LINE));
    await nothingWritten(app);
  }
  // The exchange folder itself (its To Engine inside) or the To Engine folder.
  const r=await run(app,{roots:[],answers:['"'+d.exchange+'"','Y']});
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));
  assert.equal(JSON.parse(await fs.readFile(r.file,'utf8')).mediaRoot,d.toEngine);
  const app2=await appRoot(path.join(parent,'second'));
  const r2=await run(app2,{roots:[],answers:[d.toEngine,'Y']});
  assert.equal(r2.exitCode,0);
});

test('a folder without the feed file is not the exchange; an unreadable feed stops with its code and nothing is written',async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent);
  const nofeed=await drive(parent,'G',{feed:false});
  const r=await run(app,{roots:[nofeed.root]});
  assert.equal(r.answer.code,'MACHINE_FILE_EXCHANGE_NOT_FOUND');await nothingWritten(app);
  const bad=await drive(parent,'H');await fs.writeFile(path.join(bad.toEngine,'feed.json'),'{"not":"a feed"}');
  const b=await run(app,{roots:[bad.root],answers:['Y']});
  assert.deepEqual(b.answer,{ok:false,step:'machine-file',code:'SETUP_FEED_METADATA_INVALID',done:{}});await nothingWritten(app);
  const big=await drive(parent,'I');await fs.writeFile(path.join(big.toEngine,'feed.json'),Buffer.alloc(70000,32));
  const l=await run(app,{roots:[big.root],answers:['Y']});
  assert.equal(l.answer.code,'SETUP_FEED_LIMIT_EXCEEDED');await nothingWritten(app);
  assert.equal(b.asked.length+l.asked.length,0,'nothing asked before the feed is read');
});

test('reports: one leaf is added, several are numbered, other folder names are not leaves',async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent);
  const leaf=crypto.randomUUID(),leaf2=crypto.randomUUID();
  const one=await drive(parent,'G',{leaves:[leaf,'Not an installation id',leaf.toUpperCase().replace(/^./,'f')]});
  const r=await run(app,{roots:[one.root],answers:['Y']});
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));
  const leafPath=path.join(one.exchange,'From Engine',leaf);
  assert.deepEqual(JSON.parse(await fs.readFile(r.file,'utf8')).source.reports,{folder:leafPath,stateDirectory:'private/reports'});
  assert.ok(r.shown.includes('  Reports folder: '+leafPath));assert.equal(r.shown.includes(mfs.REPORTS_OFF_LINE),false);
  const machine=await loadGameDayMachineConfig(r.file,{appRoot:app,nodeExecutable:process.execPath});
  assert.equal(machine.source.reports.folder,leafPath);

  const app2=await appRoot(path.join(parent,'two')),both=await drive(parent,'H',{leaves:[leaf,leaf2]});
  const no=await run(app2,{roots:[both.root],answers:['9']});
  assert.equal(no.answer.code,'MACHINE_FILE_NOT_CHOSEN');await nothingWritten(app2);
  const sorted=[leaf,leaf2].sort();
  const yes=await run(app2,{roots:[both.root],answers:['2','Y']});
  assert.equal(yes.exitCode,0,JSON.stringify(yes.answer));
  assert.equal(JSON.parse(await fs.readFile(yes.file,'utf8')).source.reports.folder,path.join(both.exchange,'From Engine',sorted[1]));
});

test('a file the loader refuses is not left behind, and neither is config.json',async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent),d=await drive(parent,'G');
  const r=await run(app,{roots:[d.root],answers:['Y'],extra:{loadMachine:async()=>{throw Error('refused');}}});
  assert.deepEqual(r.answer,{ok:false,step:'machine-file',code:'MACHINE_CONFIG_INVALID',done:{}});
  await nothingWritten(app);
  // Two equal store ids never make a file.
  const same=await run(app,{roots:[d.root],answers:['Y'],extra:{randomUUID:()=>'6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c'}});
  assert.equal(same.answer.code,'MACHINE_FILE_WRITE_FAILED');await nothingWritten(app);
});

test('only the fixed machine file, and only without --pin-offline or --autostart, is written',async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent),d=await drive(parent,'G');
  const never={ask:async()=>{throw Error('asked');}};
  const file=path.join(app,'config','piraiders-app.json');
  for(const argv of [['--machine',file,'--pin-offline'],['--machine',file,'--autostart','off'],['--machine',path.join(app,'config','other.json')]]){
    const r=await run(app,{roots:[d.root],argv,extra:never});
    assert.equal(r.answer.code,'MACHINE_CONFIG_INVALID',argv.join(' '));
    await nothingWritten(app);
  }
});

test('the default drive search is every drive letter on Windows and nothing elsewhere',()=>{
  assert.deepEqual(mfs.defaultDriveRoots('linux'),[]);
  const win=mfs.defaultDriveRoots('win32');
  assert.equal(win.length,26);assert.equal(win[0],'A:\\');assert.equal(win[6],'G:\\');
});

// Hosted Windows: a drive letter of its own (subst), found by the default drive search.
function substDrive(target){
  for(const letter of 'ZYXWVUTSRQPONMLKJIH'){
    const root=letter+':\\';
    if(fsSync.existsSync(root))continue;
    const made=spawnSync('subst',[letter+':',target],{encoding:'utf8',windowsHide:true,timeout:30000});
    if(made.status===0&&fsSync.existsSync(root))return{root,remove:()=>spawnSync('subst',[letter+':','/D'],{windowsHide:true,timeout:30000})};
  }
  return null;
}
test('Windows: Setup finds the exchange on a drive letter of its own and writes a machine file the loader accepts',{skip:process.platform!=='win32'&&'Windows only'},async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent),d=await drive(parent,'drive');
  const sub=substDrive(d.root);assert.ok(sub,'a free drive letter for subst');t.after(()=>sub.remove());
  // S: nothing is paired in this exchange, so Setup asks to look again or go on without it first.
  const c=console_(['S','Y']),file=path.join(app,'config','piraiders-app.json');
  const r=await main(['--machine',file],{appRoot:app,nodeExecutable:process.execPath,notice:c.notice,
    vcRuntime:{ask:async()=>null},autostart:{ask:async()=>null},machineFile:{ask:c.ask}});
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));
  assert.equal(r.answer.machineFile,'written');assert.equal(r.answer.done.source,'direct');
  const written=JSON.parse(await fs.readFile(file,'utf8'));
  assert.equal(written.mediaRoot.toLowerCase(),(await fs.realpath(path.join(sub.root,'My Drive','PiRaiders Broadcast Exchange','To Engine'))).toLowerCase());
  await loadGameDayMachineConfig(file,{appRoot:app,nodeExecutable:process.execPath});
});

test('the checklist and README say Setup writes the file, with every code it answers and the by-hand way kept',async()=>{
  const checklist=await fs.readFile(path.join(ROOT,'packaging','windows','OPERATOR-CHECKLIST.md'),'utf8');
  const step3=checklist.split('## 3. Write the machine file')[1].split('\n## 4.')[0];
  assert.match(step3,/\*\*Source mode: Setup writes it for you\.\*\*/);
  assert.ok(step3.includes(mfs.NOT_FOUND_LINE));
  assert.ok(step3.includes('**'+mfs.CONFIRM_PROMPT.trim()+'**'));
  for(const code of mfs.CODES)assert.ok(step3.includes('`'+code+'`'),code);
  for(const code of require('../scripts/lib/reports-section-setup.cjs').CODES)assert.ok(step3.includes('`'+code+'`'),code);
  assert.match(step3,/\*\*By hand\*\*/);assert.match(step3,/replace every `<REPLACE: \.\.\.>` value/);
  const readme=await fs.readFile(path.join(ROOT,'packaging','windows','README-WINDOWS.md'),'utf8');
  assert.match(readme,/Setup writes the machine file for you \(Q-077\)/);
  assert.match(readme,/By hand instead: copy `app\/config\/piraiders-app\.source\.example\.json`/);
});

// Review round: a refusal after config.json was written takes it back, and the folders this run made.
test('a refusal after config.json leaves neither config.json nor the folders this run made',async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent),d=await drive(parent,'G');
  await fs.writeFile(path.join(app,'LOG'),'a file where a folder belongs');
  const r=await run(app,{roots:[d.root],answers:['y']});
  assert.deepEqual(r.answer,{ok:false,step:'machine-file',code:'MACHINE_FILE_SPX_CONFIG_FAILED',done:{}});
  assert.deepEqual((await fs.readdir(app)).sort(),['LOG','config']);
  assert.equal(await fs.readFile(path.join(app,'LOG'),'utf8'),'a file where a folder belongs');
  // The link step refused (a machine file appeared meanwhile): config.json and the folders go too.
  await fs.rm(path.join(app,'LOG'));
  const file=path.join(app,'config','piraiders-app.json');
  const late=await run(app,{roots:[d.root],answers:['y'],extra:{loadMachine:async()=>{await fs.writeFile(file,'{"theirs":true}');}}});
  assert.equal(late.answer.code,'MACHINE_FILE_WRITE_FAILED');
  assert.equal(await fs.readFile(file,'utf8'),'{"theirs":true}');
  assert.deepEqual((await fs.readdir(app)).sort(),['config']);
});

test('the drives are probed together, in the roots\' order',async t=>{
  const parent=await tempRoot(t),one=await drive(parent,'F'),two=await drive(parent,'G');
  assert.deepEqual(await mfs.findExchanges([two.root,path.join(parent,'none'),one.root]),[two.toEngine,one.toEngine]);
});

const EX='PiRaiders Broadcast Exchange';
test('the exchange only at the top, or only in AppData: found there; after Y the machine file names that place',async t=>{
  const parent=await tempRoot(t),top=await drive(parent,'G',{toBoards:true}),inside=await drive(parent,'H',{appData:true,toBoards:true,leaves:['0b9d6f1e-2c4a-4e8b-9f3d-7a6c5b4e3d21']});
  assert.deepEqual(await mfs.findExchanges([top.root]),[top.toEngine]);
  assert.deepEqual(await mfs.findExchanges([inside.root]),[inside.toEngine]);
  const app=await appRoot(parent),r=await run(app,{roots:[inside.root],answers:['Y']});
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));
  assert.ok(r.shown.includes('  Exchange folder: '+inside.toEngine));
  const written=JSON.parse(await fs.readFile(r.file,'utf8'));
  assert.equal(written.mediaRoot,inside.toEngine);assert.equal(written.source.expectedCanonicalRoot,inside.toEngine);
  assert.equal(written.source.reports.folder,path.join(inside.exchange,'From Engine','0b9d6f1e-2c4a-4e8b-9f3d-7a6c5b4e3d21'));
});
test('the exchange in Drive\'s PiRaiders folder, where the Scheduler makes it, is found without a pasted path; one in My Drive too is listed beside it',async t=>{
  const parent=await tempRoot(t),leaf='0b9d6f1e-2c4a-4e8b-9f3d-7a6c5b4e3d21',mine=await drive(parent,'O',{own:true,appData:true,toBoards:true,leaves:[leaf]});
  assert.deepEqual(await mfs.findExchanges([mine.root]),[mine.toEngine]);
  const app=await appRoot(parent),r=await run(app,{roots:[mine.root],answers:['Y']});
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));
  const written=JSON.parse(await fs.readFile(r.file,'utf8'));
  assert.equal(written.source.expectedCanonicalRoot,mine.toEngine);assert.equal(written.source.reports.folder,path.join(mine.exchange,'From Engine',leaf));
  const top=await drive(parent,'O',{toBoards:true});
  assert.deepEqual(await mfs.findExchanges([mine.root]),[top.toEngine,mine.toEngine]);
});
test('a drive that never answers is asked for one place only, and a healthy one is still found',async t=>{
  const parent=await tempRoot(t),good=await drive(parent,'O',{own:true,appData:true,toBoards:true}),dead=path.join(parent,'dead'),asked=[];
  const slow=new Proxy(fs,{get:(target,name)=>typeof target[name]!=='function'?target[name]:(at,...rest)=>{
    if(!String(at).startsWith(dead))return target[name](at,...rest);
    asked.push(path.relative(dead,String(at)));return new Promise(()=>{});}});
  assert.deepEqual(await mfs.findExchanges([dead,good.root],{fs:slow}),[good.toEngine]);
  assert.ok(asked.length>0);assert.deepEqual(asked.filter(at=>at.split(path.sep)[1]==='PiRaiders'),[]);
});
const SPIED=['readdir','realpath','stat','lstat','open','readFile'];
function spyFs(t){const looked=[];
  for(const name of SPIED){const real=fs[name];t.mock.method(fs,name,(...args)=>{looked.push({name,at:String(args[0])});return real.apply(fs,args);});}
  return looked;}
function onlyTheExchangeUnder(looked,appData){
  const under=looked.filter(({at})=>{const rel=path.relative(appData,at);return rel!==''&&!rel.startsWith('..')&&!path.isAbsolute(rel);});
  for(const {name,at} of under){const rel=path.relative(appData,at);assert.ok(rel===EX||rel.startsWith(EX+path.sep),name+' looked at AppData\'s '+rel.split(path.sep)[0]);}
  return under;}
test('Setup looks at nothing in AppData but the exchange, found or pasted, whichever place wins',async t=>{
  for(const appDataWins of [false,true]){
    const parent=await tempRoot(t),top=await drive(parent,'G',{toBoards:!appDataWins}),mine=path.join(top.root,'My Drive'),appData=path.join(mine,'AppData');
    const inside=appDataWins?await drive(parent,'G',{appData:true,toBoards:true}):null;
    if(!appDataWins)await fs.mkdir(path.join(appData,EX,'To Engine'),{recursive:true});
    for(const other of ['Backups','Data exports','Bug reports']){await fs.mkdir(path.join(appData,other,'inner'),{recursive:true});await fs.writeFile(path.join(appData,other,'feed.json'),'{}');}
    const want=appDataWins?inside.toEngine:top.toEngine;
    for(const route of ['found','pasted']){
      const app=await appRoot(await tempRoot(t)),looked=spyFs(t);
      const r=await run(app,route==='found'?{roots:[top.root],answers:['Y']}:{roots:[],answers:[top.exchange,'Y']});
      t.mock.restoreAll();
      assert.equal(r.exitCode,0,JSON.stringify(r.answer));
      assert.equal(JSON.parse(await fs.readFile(r.file,'utf8')).source.expectedCanonicalRoot,want);
      const under=onlyTheExchangeUnder(looked,appData);
      assert.ok(under.length>0,'the spy saw the AppData place being asked about');
      for(const name of ['stat','lstat','realpath'])assert.ok(looked.some(call=>call.name===name),name+' is spied');
    }
  }
});
test('top and AppData both there, neither with To Boards: AppData wins (the rule Game Day follows too)',async t=>{
  const parent=await tempRoot(t),top=await drive(parent,'G'),inside=await drive(parent,'G',{appData:true});
  assert.deepEqual(await mfs.findExchanges([top.root]),[inside.toEngine]);
});
test('a full top without To Boards beside an empty AppData shell: AppData wins, so Setup finds nothing and writes nothing',async t=>{
  const parent=await tempRoot(t),app=await appRoot(parent),top=await drive(parent,'G');
  await fs.mkdir(path.join(top.root,'My Drive','AppData',EX),{recursive:true});
  assert.deepEqual(await mfs.findExchanges([top.root]),[]);
  const r=await run(app,{roots:[top.root],answers:['']});
  assert.equal(r.answer.code,'MACHINE_FILE_EXCHANGE_NOT_FOUND');
  assert.ok(r.shown.includes(mfs.NOT_FOUND_LINE));
  await nothingWritten(app);
});
test('an exchange in AppData with To Boards wins over one left at the top, as at run time',async t=>{
  const parent=await tempRoot(t),top=await drive(parent,'G'),inside=await drive(parent,'G',{appData:true,toBoards:true});
  assert.deepEqual(await mfs.findExchanges([top.root]),[inside.toEngine]);
});
test('a pasted path at either place is accepted, and follows the place rule',async t=>{
  const parent=await tempRoot(t),inside=await drive(parent,'G',{appData:true,toBoards:true});
  assert.equal(await mfs.pastedExchange('"'+inside.exchange+'"'),inside.toEngine);
  assert.equal(await mfs.pastedExchange(inside.toEngine),inside.toEngine);
  const top=await drive(parent,'G');
  assert.equal(await mfs.pastedExchange(top.exchange),inside.toEngine);
  const alone=await drive(parent,'K');
  assert.equal(await mfs.pastedExchange(alone.exchange),alone.toEngine);
  const app=await appRoot(parent),r=await run(app,{roots:[],answers:[inside.exchange,'Y']});
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));
  assert.equal(JSON.parse(await fs.readFile(r.file,'utf8')).source.expectedCanonicalRoot,inside.toEngine);
});
test('pasted: a folder it cannot split stays as pasted; the place rule decides at either place',async t=>{
  const parent=await tempRoot(t);
  const copy=path.join(parent,'Copy of the exchange','To Engine');await fs.mkdir(copy,{recursive:true});
  await fs.copyFile(path.join((await drive(parent,'Z')).toEngine,'feed.json'),path.join(copy,'feed.json'));
  assert.equal(await mfs.pastedExchange(copy),copy);
  assert.equal(await mfs.pastedExchange(path.dirname(copy)),copy);
  const top=await drive(parent,'G');await fs.mkdir(path.join(top.root,'My Drive','AppData',EX,'To Boards'),{recursive:true});
  assert.equal(await mfs.pastedExchange(top.exchange),null);
  const app=await appRoot(parent),r=await run(app,{roots:[],answers:[top.toEngine,'Y']});
  assert.equal(r.answer.code,'MACHINE_FILE_EXCHANGE_NOT_FOUND');await nothingWritten(app);
  const full=await drive(parent,'H',{toBoards:true}),inside=await drive(parent,'H',{appData:true});
  assert.equal(await mfs.pastedExchange(inside.exchange),full.toEngine,'AppData pasted, To Boards at the top: the top wins');
  assert.equal(await mfs.pastedExchange(inside.toEngine),full.toEngine);
});
