'use strict';
// #325: Setup adds the machine file's `courier` section. Real setup command, loader, safe read and board list rules on
// temporary folders; an injected console and files folder. Board lists are the courier's synthetic fixtures.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {main}=require('../scripts/piraiders-setup.cjs');
const {loadGameDayMachineConfig}=require('../scripts/lib/game-day-catalog.cjs');
const section=require('../scripts/lib/courier-section-setup.cjs');
const {exchangeDocuments}=require('../scripts/exchange-activation-fixture.cjs');
const ROOT=path.resolve(__dirname,'..'),LEAF='0b9d6f1e-2c4a-4e8b-9f3d-7a6c5b4e3d21';
const LIST=path.join(__dirname,'fixtures','courier-board-lists','board-lists','01-valid','list.json');
const exists=async p=>{try{await fs.lstat(p);return true;}catch{return false;}};

// An extracted app and one Drive with the exchange; boards: key -> name, or null for a folder with no list.
async function pc(t,{boards={BD0001:'East gym',BD0002:'West gym'},leaves=[LEAF],appData=false}={}){
  const parent=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders courier setup ')));
  t.after(()=>fs.rm(parent,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const app=path.join(parent,'bundle','app'),base=path.join(parent,'G','My Drive'),exchange=path.join(base,...(appData?['AppData']:[]),'PiRaiders Broadcast Exchange');
  await fs.mkdir(path.join(app,'config'),{recursive:true});
  for(const name of ['piraiders-app.source.example.json','spx-app.example.json'])await fs.copyFile(path.join(ROOT,'packaging','windows',name),path.join(app,'config',name));
  for(const [relative,bytes] of exchangeDocuments().files){const file=path.join(exchange,'To Engine',...relative.split('/'));await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes);}
  for(const leaf of leaves)await fs.mkdir(path.join(exchange,'From Engine',leaf),{recursive:true});
  const list=JSON.parse(await fs.readFile(LIST,'utf8'));
  for(const [boardKey,boardName] of Object.entries(boards)){const dir=path.join(exchange,'To Boards',boardKey);await fs.mkdir(dir,{recursive:true});
    if(boardName)await fs.writeFile(path.join(dir,'list.json'),JSON.stringify({...list,boardKey,boardName}));}
  return{parent,app,base,exchange,root:path.join(parent,'G'),files:path.join(parent,'PiRaiders Files'),file:path.join(app,'config','piraiders-app.json')};
}
// answers: the machine file's Y first when it is not there yet; boards: the answer to the boards question.
async function setup(p,{boards=null,argv=[],courier={}}={}){
  const asked=[],shown=[];
  const r=await main(['--machine',p.file,...argv],{appRoot:p.app,nodeExecutable:process.execPath,notice:line=>shown.push(line),
    vcRuntime:{ask:async()=>null},autostart:{ask:async()=>null},machineFile:{driveRoots:[p.root],ask:async()=>'Y'},
    courier:{filesRoot:p.files,ask:async prompt=>{asked.push(prompt);return boards;},...courier}});
  return{...r,asked,shown,courier:r.answer.courier};
}
const load=p=>loadGameDayMachineConfig(p.file,{appRoot:p.app,nodeExecutable:process.execPath});
const temps=async p=>(await fs.readdir(path.dirname(p.file))).filter(name=>name.endsWith('.tmp'));

test('a new PC: Setup writes the machine file, asks the boards by name and adds the section with its two folders',async t=>{
  const p=await pc(t),r=await setup(p,{boards:'2'});
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));assert.equal(r.answer.machineFile,'written');
  assert.deepEqual({...r.courier},{state:'present',change:'added',code:null});
  assert.deepEqual(r.asked,[section.BOARDS_PROMPT]);
  for(const line of ['  1. East gym (BD0001)','  2. West gym (BD0002)','  '+path.join(p.files,'Logos'),'  '+path.join(p.files,'Colours'),section.ADDED_LINE])assert.ok(r.shown.includes(line),line);
  const machine=await load(p),on=name=>({on:true,folder:path.join(p.files,name)}),off={on:false,folder:null};
  assert.deepEqual(JSON.parse(JSON.stringify(machine.courier)),{driveFolder:p.base,stateDirectory:path.join(p.app,'private','courier'),boards:['BD0002'],
    jobs:{hype_videos:off,game_night_stills:off,logos:on('Logos'),school_colours:on('Colours')}});
  for(const name of ['Logos','Colours'])assert.deepEqual(await fs.readdir(path.join(p.files,name)),[],name);
  assert.deepEqual(await temps(p),[]);
  for(const secret of [p.parent,'East gym','BD0002'])assert.equal(JSON.stringify(r.answer).includes(secret),false,'the answer holds codes only');
  // Again: the section is there, so nothing is asked and nothing changes.
  const before=await fs.readFile(p.file),again=await setup(p,{courier:{ask:async()=>{throw Error('asked');}}});
  assert.deepEqual({...again.courier},{state:'present',change:'not-asked',code:null});
  assert.deepEqual(await fs.readFile(p.file),before);
});

test('an existing machine file without the section gets it, and every other byte stays',async t=>{
  for(const line of ['\n','\r\n']){
    const p=await pc(t);await setup(p);
    const hand=(await fs.readFile(p.file,'utf8')).replace('"schemaVersion": 1','"schemaVersion":   1').replace(/\n/g,line)+line;
    assert.equal(hand.includes('"courier"'),false);await fs.writeFile(p.file,hand);
    const r=await setup(p,{boards:' 2, 1 2'});
    assert.equal(r.exitCode,0,JSON.stringify(r.answer));
    const now=await fs.readFile(p.file,'utf8'),kept=hand.slice(0,hand.lastIndexOf('}')).trimEnd();
    assert.ok(now.startsWith(kept+','+line+'  "courier": {'+line));assert.ok(now.endsWith(line+'}'+line+line));
    assert.equal(line==='\r\n'&&/[^\r]\n/.test(now),false,'one kind of line end');
    assert.deepEqual([...(await load(p)).courier.boards],['BD0001','BD0002']);
  }
});

test('a section that is there is never changed, even one with everything off',async t=>{
  const p=await pc(t);await setup(p);
  const machine=JSON.parse(await fs.readFile(p.file,'utf8'));
  machine.courier={driveFolder:p.base,stateDirectory:'private/mine',boards:[],jobs:{}};
  const bytes=JSON.stringify(machine);await fs.writeFile(p.file,bytes);
  const r=await setup(p,{boards:'1',courier:{ask:async()=>{throw Error('asked');}}});
  assert.equal(r.exitCode,0);assert.deepEqual({...r.courier},{state:'present',change:'not-asked',code:null});
  assert.equal(await fs.readFile(p.file,'utf8'),bytes);assert.equal(await exists(p.files),false);
});

test('no board list, or none that reads: a fixed code, nothing asked or written, and Setup still finishes',async t=>{
  for(const boards of [{},{BD0001:null}]){
    const p=await pc(t,{boards}),r=await setup(p,{courier:{ask:async()=>{throw Error('asked');}}});
    assert.equal(r.exitCode,0,JSON.stringify(r.answer));
    assert.deepEqual({...r.courier},{state:'off',change:'not-asked',code:'COURIER_SETUP_NO_BOARD_LIST'});
    assert.ok(r.shown.includes(section.NO_LIST_LINE));
    assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(p.file,'utf8')),'courier'),false);assert.equal(await exists(p.files),false);
  }
  const p=await pc(t,{boards:{BD0001:'East gym',BD0002:null}}),r=await setup(p);
  assert.ok(r.shown.includes('  One more board has no list this PC can read yet.'));
});

test('reports off: not asked, because the section needs them',async t=>{
  const p=await pc(t,{leaves:[]}),r=await setup(p,{boards:'1'});
  assert.equal(r.exitCode,0);assert.deepEqual(r.asked,[]);
  assert.deepEqual({...r.courier},{state:'off',change:'not-asked',code:'COURIER_SETUP_REPORTS_OFF'});
});

test('no answer or Enter leaves it off; anything but numbers from the list refuses; neither writes anything',async t=>{
  const p=await pc(t);await setup(p);const before=await fs.readFile(p.file);
  for(const [boards,change,code,exit] of [[null,'declined',null,0],['  ','declined',null,0],['0','failed','COURIER_SETUP_NOT_CHOSEN',1],
    ['1,3','failed','COURIER_SETUP_NOT_CHOSEN',1],['BD0001','failed','COURIER_SETUP_NOT_CHOSEN',1],['1-2','failed','COURIER_SETUP_NOT_CHOSEN',1]]){
    const r=await setup(p,{boards});
    assert.deepEqual({...r.courier},{state:'off',change,code},String(boards));assert.equal(r.exitCode,exit,String(boards));
    assert.deepEqual(await fs.readFile(p.file),before);assert.equal(await exists(p.files),false);
  }
  const nine=await pc(t,{boards:Object.fromEntries([1,2,3,4,5,6,7,8,9].map(n=>['BD000'+n,'Board '+n]))});
  assert.equal((await setup(nine,{boards:'1,2,3,4,5,6,7,8,9'})).courier.code,'COURIER_SETUP_NOT_CHOSEN','a PC serves at most 8');
});

test('--pin-offline and --autostart never ask',async t=>{
  const p=await pc(t);await setup(p);
  for(const argv of [['--pin-offline'],['--autostart','off']]){
    const r=await setup(p,{argv,courier:{ask:async()=>{throw Error('asked');}}});
    assert.equal(Object.hasOwn(r.answer,'courier'),false,argv[0]);
  }
});

test('a folder that cannot be made, a refused file or one changed meanwhile: nothing is left behind',async t=>{
  const p=await pc(t);await setup(p);const before=await fs.readFile(p.file);
  const refused=async(code,courier)=>{const r=await setup(p,{boards:'1',courier});
    assert.deepEqual({...r.courier},{state:'off',change:'failed',code});assert.equal(r.exitCode,1);assert.deepEqual(await temps(p),[]);};
  await fs.mkdir(p.files);await fs.writeFile(path.join(p.files,'Colours'),'a file');
  await refused('COURIER_SETUP_FOLDER_FAILED');
  assert.deepEqual(await fs.readdir(p.files),['Colours'],'what was there stays');await fs.rm(p.files,{recursive:true});
  await refused('COURIER_SETUP_FOLDER_FAILED',{filesRoot:path.join(path.dirname(p.app),'files')});
  await refused('COURIER_SETUP_FOLDER_FAILED',{filesRoot:null});
  await refused('COURIER_SETUP_REFUSED',{loadMachine:async()=>{throw Error('refused');}});
  assert.deepEqual(await fs.readFile(p.file),before);assert.equal(await exists(p.files),false);
  await refused('COURIER_SETUP_WRITE_FAILED',{loadMachine:async()=>{await fs.appendFile(p.file,'\n');}});
  assert.deepEqual(await fs.readFile(p.file),Buffer.concat([before,Buffer.from('\n')]),'the other change stays');
  assert.equal(await exists(p.files),false);
});

test('the exchange in AppData: the section still names the PiRaiders folder it is in',async t=>{
  const p=await pc(t,{appData:true}),r=await setup(p,{boards:'1'});
  assert.equal(r.exitCode,0,JSON.stringify(r.answer));assert.equal((await load(p)).courier.driveFolder,p.base);
});

test('an exchange at the top of a drive is in that drive\'s root',{skip:process.platform!=='win32'&&'Windows only'},()=>{
  assert.equal(section.driveFolderOf('X:\\PiRaiders Broadcast Exchange\\To Engine'),'X:\\');
  assert.equal(section.driveFolderOf('G:\\My Drive\\PiRaiders Broadcast Exchange\\To Engine'),'G:\\My Drive');
});

test('the fixed place is on the system drive, and only on Windows',()=>{
  assert.equal(section.defaultFilesRoot('win32',{SystemDrive:'D:'}),'D:\\PiRaiders Files');
  assert.equal(section.defaultFilesRoot('win32',{}),'C:\\PiRaiders Files');
  assert.equal(section.defaultFilesRoot('linux',{}),null);
});

test('the checklist says what Setup asks and has a line for every code',async()=>{
  const step=(await fs.readFile(path.join(ROOT,'packaging','windows','OPERATOR-CHECKLIST.md'),'utf8')).split('## 4b.')[1].split('\n## ')[0];
  assert.ok(step.includes(section.BOARDS_PROMPT.split('.')[0]));assert.ok(step.includes('C:\\PiRaiders Files\\Logos'));
  for(const code of section.CODES)assert.ok(step.includes('| `'+code+'` |'),code);
});
