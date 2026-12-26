'use strict';
// Q-044: remote Game Day's printed firewall command and the owner's documents.
// Setup prints one reviewable Windows firewall command (inbound, TCP, the SPX
// port only, remote address = the machine file's list) and never runs it;
// nothing is printed for an empty list. README-WINDOWS.md and
// OPERATOR-CHECKLIST.md carry the owner's steps with "the SPX login" wording
// only. Linux checks; the command itself is not run anywhere.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {readFileSync}=require('node:fs');
const remote=require('../scripts/lib/remote-game-day.cjs');
const {main}=require('../scripts/piraiders-setup.cjs');
const {exchangeDocuments}=require('../scripts/exchange-activation-fixture.cjs');
const repo=path.resolve(__dirname,'..');
const LISTED=['192.0.2.10','2001:DB8:0:0::1'];
const ADD='netsh advfirewall firewall add rule name="PiRaiders remote Game Day" dir=in action=allow protocol=TCP localport=5656 remoteip=192.0.2.10,2001:db8::1 enable=yes';
const REMOVE='netsh advfirewall firewall delete rule name="PiRaiders remote Game Day"';

test('the firewall command: inbound, TCP, the SPX port only, remote address = the canonical list',()=>{
  assert.equal(typeof remote.firewallCommands,'function','firewallCommands exists');
  const commands=remote.firewallCommands({allowedAddresses:remote.normalizeRemoteGameDay({allowedAddresses:LISTED}).allowedAddresses,port:5656});
  assert.deepEqual({...commands},{add:ADD,remove:REMOVE});
  for(const part of ['dir=in','action=allow','protocol=TCP','localport=5656','remoteip=192.0.2.10,2001:db8::1'])assert.ok(commands.add.split(' ').includes(part),part);
  assert.ok(!/remoteip=any|localsubnet|program=|7788|5250/i.test(commands.add),'no other port, program or address scope');
});

test('the firewall command: nothing for an empty list, a bad port or anything but numeric addresses',()=>{
  assert.equal(remote.firewallCommands({allowedAddresses:[],port:5656}),null);
  assert.equal(remote.firewallCommands({port:5656}),null);
  for(const port of [0,65536,'5656',5656.5,null,undefined])assert.equal(remote.firewallCommands({allowedAddresses:['192.0.2.10'],port}),null,String(port));
  for(const bad of [['192.0.2.0/24'],['stadium-pc.invalid'],['192.0.2.10 remoteip=any'],['192.0.2.10"'],['0.0.0.0'],['*']])
    assert.equal(remote.firewallCommands({allowedAddresses:bad,port:5656}),null,bad[0]);
  assert.deepEqual(remote.firewallNotice({allowedAddresses:[],port:5656}),[]);
  const unknown=remote.firewallNotice({allowedAddresses:['192.0.2.10'],port:null});
  assert.equal(unknown.length,1);assert.match(unknown[0],/no firewall command printed/);assert.ok(!unknown[0].includes('netsh'));
  const lines=remote.firewallNotice({allowedAddresses:['192.0.2.10'],port:5656});
  assert.equal(lines.length,3);assert.match(lines[0],/as administrator\. Setup never runs it\.$/);assert.match(lines[1],/^netsh advfirewall firewall add rule /);assert.ok(lines[2].endsWith(REMOVE));
});

async function machine(t,{addresses,port=5656}={}){
  const parent=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders firewall setup ')));t.after(()=>fs.rm(parent,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const appRoot=path.join(parent,'app'),exchange=path.join(parent,'exchange'),docs=exchangeDocuments();
  await fs.mkdir(path.join(appRoot,'config'),{recursive:true});await fs.writeFile(path.join(appRoot,'config','spx.json'),JSON.stringify({general:{port}}));
  for(const [relative,bytes] of docs.files){const file=path.join(exchange,...relative.split('/'));await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes);}
  for(const dir of ['cache','runtime','catalog'])await fs.mkdir(path.join(parent,dir));
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(parent,'catalog'),mediaRoot:exchange,cacheRoot:path.join(parent,'cache'),runtimeRoot:path.join(parent,'runtime'),
    caspar:{executable:path.join(appRoot,'components','casparcg.exe'),cwd:path.join(appRoot,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'firewall-test',journalDirectory:path.join(parent,'private','journal'),journalStoreId:crypto.randomUUID(),
      approvalDirectory:path.join(parent,'private','approvals'),approvalStoreId:crypto.randomUUID(),expectedCanonicalRoot:exchange,binding:{...docs.binding}},
    ...(addresses?{remoteGameDay:{allowedAddresses:addresses}}:{})};
  const file=path.join(parent,'machine.json');await fs.writeFile(file,JSON.stringify(raw));
  return{appRoot,file};
}
// The rules Setup makes itself (#376) are not in place here.
const options=(m,lines)=>({firewall:{report:async()=>({state:'missing'}),ask:async()=>null},appRoot:m.appRoot,nodeExecutable:process.execPath,notice:line=>lines.push(line)});

test('Setup prints the firewall command for a listed computer and never runs it; the JSON answer carries no address',async t=>{
  const m=await machine(t,{addresses:LISTED}),lines=[];
  const result=await main(['--machine',m.file],options(m,lines));
  assert.equal(result.exitCode,0,JSON.stringify(result.answer));
  const firewall=lines.filter(line=>/netsh|Remote Game Day/.test(line));
  assert.equal(firewall.length,3,lines.join('\n'));assert.equal(firewall[1],ADD);assert.ok(firewall[2].endsWith(REMOVE));
  // Never run: the command is only text; neither file can start a process.
  for(const file of ['scripts/lib/remote-game-day.cjs','scripts/piraiders-setup.cjs'])assert.ok(!/child_process|\bexec(?:File)?\(|\bspawn\(/.test(readFileSync(path.join(repo,file),'utf8')),file);
  const json=JSON.stringify(result.answer);for(const address of ['192.0.2.10','2001:db8::1','netsh'])assert.ok(!json.includes(address),address);
});

test('Setup prints nothing about the firewall for an empty or absent list, or with --pin-offline',async t=>{
  for(const addresses of [undefined,[]]){
    const m=await machine(t,{addresses}),lines=[];const r=await main(['--machine',m.file],options(m,lines));
    assert.equal(r.exitCode,0);assert.deepEqual(lines.filter(line=>/netsh|Remote Game Day|firewall/i.test(line)),[]);
  }
  const m=await machine(t,{addresses:LISTED}),lines=[];await main(['--machine',m.file,'--pin-offline'],options(m,lines));
  assert.deepEqual(lines.filter(line=>/netsh|Remote Game Day|firewall/i.test(line)),[]);
});

test('Setup says so instead of printing a command when the SPX port cannot be read',async t=>{
  const m=await machine(t,{addresses:LISTED,port:'not a port'}),lines=[];await main(['--machine',m.file],options(m,lines));
  const firewall=lines.filter(line=>/Remote Game Day/.test(line));
  assert.equal(firewall.length,1);assert.match(firewall[0],/no firewall command printed/);assert.ok(!lines.some(line=>line.includes('netsh')));
});

test('Setup prints no command to run by hand once its own rules cover the listed computers; --firewall on|off asks nothing else',async t=>{
  const m=await machine(t,{addresses:LISTED}),lines=[],calls=[],base=options(m,lines);
  const firewall={report:async()=>({state:'missing'}),ask:async()=>true,change:async value=>{calls.push([value.action,value.machineFile]);return{state:value.action==='on'?'ready':'missing',change:value.action==='on'?'added':'removed'};}};
  const made=await main(['--machine',m.file],{...base,firewall});assert.deepEqual({...made.answer.firewall},{state:'ready',change:'added'});assert.ok(!lines.some(line=>line.includes('netsh')));
  const quiet={vcRuntime:{ask:()=>assert.fail('asked')},autostart:{ask:()=>assert.fail('asked')}};
  const off=await main(['--machine',m.file,'--firewall','off'],{...base,...quiet,firewall:{...firewall,ask:()=>assert.fail('asked')}});assert.equal(off.answer.firewall.change,'removed');assert.ok(!lines.some(line=>line.includes('netsh')));
  const bad=await main(['--machine',m.file,'--firewall','on'],{...base,firewall:{...firewall,change:async()=>({state:'missing',change:'failed'})}});assert.equal(bad.exitCode,1);
  assert.deepEqual(calls,[['on',m.file],['off',m.file]]);assert.equal((await main(['--machine',m.file,'--firewall','maybe'],base)).exitCode,2);
});

const doc=name=>readFileSync(path.join(repo,'packaging','windows',name),'utf8');
function section(text,heading){
  const start=text.indexOf(heading);assert.ok(start>=0,'section '+heading);
  const level=/^#+/.exec(heading)[0].length,rest=text.slice(start+heading.length),next=rest.search(new RegExp('\\n#{1,'+level+'} '));
  return heading+(next<0?rest:rest.slice(0,next));
}
test('README-WINDOWS.md: remote Game Day steps for the owner, one login, what is not covered',()=>{
  const s=section(doc('README-WINDOWS.md'),'## Game Day from another computer (remote Game Day)');
  for(const words of ['remoteGameDay','allowedAddresses','the SPX login','Setup-PiRaiders.cmd','netsh advfirewall firewall add rule','as administrator','never runs it',
    'Launch-PiRaiders.cmd','off-air','Start on a Ready game','Next','Stop','outside the school network','HTTPS','CasparCG','RossTalk','delete rule'])assert.ok(s.includes(words),words);
  assert.ok(s.includes('no second account, PIN or pairing code'),'says there is one login');
  assert.ok(!/Game Day (?:login|password|account)|second login|\bPIN\b|pairing/i.test(s.replace('no second account, PIN or pairing code','')),'one login only: the SPX login');
  assert.ok(!/\b(?:10|172|192\.168)\.\d+\.\d+\.\d+/.test(s.replace(/192\.0\.2\.\d+/g,'')),'no real-looking address');
  assert.ok(doc('README-WINDOWS.md').includes('Setup adds rules to Windows Firewall only after you say yes'),'says when the package changes the firewall');assert.ok(!/changes no firewall/.test(doc('README-WINDOWS.md')));
});
test('OPERATOR-CHECKLIST.md: a remote Game Day step with the SPX login, the printed command and one off-air test',()=>{
  const s=section(doc('OPERATOR-CHECKLIST.md'),'## Game Day from your work PC (optional)');
  for(const words of ['remoteGameDay','allowedAddresses','the SPX login','Setup-PiRaiders.cmd','as administrator','Launch-PiRaiders.cmd','off-air',
    '[Start NDI output now] on a Ready game','[Play]','[Stop · black output]','This computer is not allowed to open Game Day','outside the school network','HTTPS','CasparCG','RossTalk'])assert.ok(s.includes(words),words);
  assert.ok(s.includes('no second account, PIN or pairing code'),'says there is one login');
  assert.ok(!/Game Day (?:login|password|account)|second login|\bPIN\b|pairing/i.test(s.replace('no second account, PIN or pairing code','')),'one login only: the SPX login');
});
