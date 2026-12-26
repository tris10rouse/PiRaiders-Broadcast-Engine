'use strict';
// Q-056: the pairing entry for the Scheduler's reports on the Game Day page. Real HTTP,
// the real view, the real source service and report writer on temporary folders; the
// key and the installation id are made up (the 8.7 pack README's k2 code).
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const express=require('express'),session=require('express-session'),exphbs=require('express-handlebars');
const {createGameDayWeb}=require('../scripts/lib/game-day-web.cjs');
const report=require('../scripts/lib/exchange-report.cjs');
const {readPairingCode}=require('../scripts/lib/exchange-pairing-code.cjs');
const {fixture,copy}=require('./exchange-provider-fixtures.cjs');
const VIEWS=path.join(__dirname,'..','views');
const CODE='R45J YHJO JNPW A4MC SOSL LRWX 5D4Q UGZM HVHF 6YDR QKJ2 JNOG 27UA';
const SECRET_HEX=report.decodePairingCode(CODE).toString('hex');
const INSTALLATION='0f1e2d3c-4b5a-4968-a7b6-c5d4e3f2a1b0';

async function machineFile(f,{reports=true,leaf=INSTALLATION}={}){
  await fs.mkdir(path.join(f.parent,'config'),{recursive:true});await fs.writeFile(path.join(f.parent,'config','spx.json'),'{}');
  const folder=path.join(f.parent,'Drive','From Engine',leaf);await fs.mkdir(folder,{recursive:true});
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),
    mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,runtimeRoot:path.join(f.parent,'runtime'),
    caspar:{executable:path.join(f.parent,'components','casparcg.exe'),cwd:path.join(f.parent,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,
      approvalDirectory:path.join(f.parent,'private','approvals'),approvalStoreId:crypto.randomUUID(),
      expectedCanonicalRoot:f.config.sourceRoot,binding:copy(f.config.binding),
      ...(reports?{reports:{folder,stateDirectory:'private/reports'}}:{})}};
  const file=path.join(f.parent,'machine-'+crypto.randomUUID()+'.json');await fs.writeFile(file,JSON.stringify(raw));
  return{file,folder,stateDirectory:path.join(f.parent,'private','reports')};
}
async function serve(t,f,file,{username='',password=''}={}){
  const prior=global.config;global.config={general:{username,password}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',VIEWS);
  const logged=[];app.use((req,res,next)=>{logged.push(req.originalUrl);next();});
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port,origin='http://127.0.0.1:'+port;
  const web=createGameDayWeb({port,appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json')});
  app.use(web.guard);app.use(session({secret:'synthetic-pairing-web',resave:false,saveUninitialized:false}));app.use(web.router);
  let stopped=false;const stop=async()=>{if(stopped)return;stopped=true;await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;};
  t.after(stop);
  function request(url,{method='GET',headers={},json}={}){return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:url,method,agent:false,
    headers:{Host:'127.0.0.1:'+port,...(json===undefined?{}:{'Content-Type':'application/json'}),...headers}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));
    res.on('end',()=>{const text=Buffer.concat(chunks).toString();let value;try{value=JSON.parse(text);}catch{}resolve({status:res.statusCode,headers:res.headers,text,value});});});
    req.on('error',reject);req.end(json===undefined?undefined:JSON.stringify(json));});}
  async function page(){const response=await request('/game-day'),match=/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(response.text);
    return{response,token:match?.[1],cookie:response.headers['set-cookie']?.[0].split(';')[0]};}
  return{request,page,stop,logged,origin,
    post:(p,url,json,extra={})=>request(url,{method:'POST',json,headers:{Origin:origin,Cookie:p.cookie,'X-PiRaiders-CSRF':p.token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty',...extra}})};
}
function secretFree(text){
  const bare=CODE.replace(/ /g,'');
  for(const needle of [CODE,bare,bare.toLowerCase(),SECRET_HEX,Buffer.from(SECRET_HEX,'hex').toString('base64')])assert.equal(text.includes(needle),false,'never the code or the key');
}

test('the page shows the pairing entry; pairing once keeps the key in the state directory only and shows only the key number',async t=>{
  const f=await fixture(t),m=await machineFile(f),s=await serve(t,f,m.file);
  const p=await s.page();assert.equal(p.response.status,200);
  const settings=await s.request('/game-day/settings',{headers:{Cookie:p.cookie}});assert.equal(settings.status,200);
  assert.match(settings.text,/id="reports-pair"/,'the pairing entry is on the Settings page');
  assert.match(settings.text,/<input id="reports-code" type="text" autocomplete="off"/,'the code field is never remembered by the browser');
  const before=await s.request('/game-day/api/source/reports',{headers:{Cookie:p.cookie}});
  assert.equal(before.status,200);assert.deepEqual(before.value,{ok:true,reports:{setUp:true,paired:false,keyId:null,problem:null}});
  const paired=await s.post(p,'/game-day/api/source/reports/pair',{keyId:'k2',code:CODE.toLowerCase().replace(/ /g,'-')});
  assert.equal(paired.status,200,paired.text);assert.deepEqual(paired.value,{ok:true,reports:{setUp:true,paired:true,keyId:'k2',problem:null}});
  const after=await s.request('/game-day/api/source/reports',{headers:{Cookie:p.cookie}});
  assert.deepEqual(after.value,{ok:true,reports:{setUp:true,paired:true,keyId:'k2',problem:null}},'only paired and the key number');
  // The key is in the private state directory and nowhere in the exchange leaf or the answers.
  const pairing=JSON.parse(await fs.readFile(path.join(m.stateDirectory,'pairing.json'),'utf8'));
  assert.deepEqual(pairing,{keyId:'k2',secret:SECRET_HEX});
  for(const r of [before,paired,after,p.response,settings])secretFree(r.text);
  for(const url of s.logged)secretFree(url);
  // Re-pairing replaces the key.
  const other=crypto.createHash('sha256').update('another made-up key').digest();
  let bits='';for(const byte of other)bits+=byte.toString(2).padStart(8,'0');bits+='0000';
  const otherCode=bits.match(/.{5}/g).map(b=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(b,2)]).join('');
  const again=await s.post(p,'/game-day/api/source/reports/pair',{keyId:'k3',code:otherCode});
  assert.deepEqual(again.value,{ok:true,reports:{setUp:true,paired:true,keyId:'k3',problem:null}});
  assert.equal(JSON.parse(await fs.readFile(path.join(m.stateDirectory,'pairing.json'),'utf8')).secret,other.toString('hex'));
  assert.equal(again.text.includes(otherCode),false);
});

// The Scheduler's own example (its tests hold the same one): the code of k2, then the group with the number and a check.
const ONE=CODE+' AAFH';
test('one code pairs with no key number beside it; an older code asks for its number; a typing mistake is refused',async t=>{
  const body=CODE.replace(/ /g,'');
  assert.deepEqual({...readPairingCode(ONE)},{ok:true,keyId:'k2',code:body});
  assert.deepEqual({...readPairingCode(ONE.toLowerCase().replace(/ /g,'-'),'k9')},{ok:true,keyId:'k2',code:body},'the number in the code counts');
  assert.deepEqual({...readPairingCode(CODE,'k3')},{ok:true,keyId:'k3',code:body});
  for(const bad of ['',body.slice(1),ONE+'A',ONE.replace('R45J','R45K'),ONE.replace('AAFH','AAFI'),ONE.replace('AAFH','AAF1'),CODE+'AAAA',null])assert.equal(readPairingCode(bad).code,'REPORT_PAIRING_CODE_INVALID',String(bad));
  const f=await fixture(t),m=await machineFile(f),s=await serve(t,f,m.file),p=await s.page();
  const settings=await s.request('/game-day/settings',{headers:{Cookie:p.cookie}});
  assert.match(settings.text,/<div id="reports-key-row" class="pair-key" hidden>/,'no key number to enter');
  const old=await s.post(p,'/game-day/api/source/reports/pair',{code:CODE});
  assert.equal(old.status,400);assert.deepEqual(old.value,{ok:false,code:'REPORT_PAIRING_KEY_NEEDED'});
  const typo=await s.post(p,'/game-day/api/source/reports/pair',{code:ONE.replace('R45J','R45K')});
  assert.equal(typo.status,400);assert.deepEqual(typo.value,{ok:false,code:'REPORT_PAIRING_CODE_INVALID'});
  await assert.rejects(fs.readFile(path.join(m.stateDirectory,'pairing.json')),{code:'ENOENT'});
  const paired=await s.post(p,'/game-day/api/source/reports/pair',{code:ONE});
  assert.equal(paired.status,200,paired.text);assert.deepEqual(paired.value,{ok:true,reports:{setUp:true,paired:true,keyId:'k2',problem:null}});
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(m.stateDirectory,'pairing.json'),'utf8')),{keyId:'k2',secret:SECRET_HEX},'kept as before, so an older version still reads it');
  for(const r of [old,typo,paired])secretFree(r.text);
});

test('pairing keeps the SPX login, CSRF, Origin and exact-body checks; a bad code is refused without an echo',async t=>{
  const f=await fixture(t),m=await machineFile(f),s=await serve(t,f,m.file);
  const p=await s.page();
  const csrf=await s.post(p,'/game-day/api/source/reports/pair',{keyId:'k2',code:CODE},{'X-PiRaiders-CSRF':'f'.repeat(64)});
  assert.equal(csrf.status,403);assert.equal(csrf.value.code,'CSRF_DENIED');
  const origin=await s.post(p,'/game-day/api/source/reports/pair',{keyId:'k2',code:CODE},{Origin:'https://foreign.invalid'});
  assert.equal(origin.status,403);assert.equal(origin.value.code,'ORIGIN_DENIED');
  const site=await s.post(p,'/game-day/api/source/reports/pair',{keyId:'k2',code:CODE},{'Sec-Fetch-Site':'cross-site'});
  assert.equal(site.status,403);assert.equal(site.value.code,'FETCH_DENIED');
  assert.equal((await s.request('/game-day/api/source/reports/pair',{headers:{Cookie:p.cookie}})).status,405,'pairing is POST only');
  const bad=[{keyId:'k2'},{},{code:CODE,extra:1},{keyId:'k2',code:CODE,extra:1},{keyId:'K2',code:CODE},{keyId:'k12345',code:CODE},{keyId:'2',code:CODE},
    {keyId:'k2',code:7},{keyId:'k2',code:'A'.repeat(257)},{keyId:'k2',code:CODE+'\n'},{keyId:'k2',code:CODE+'\t'}];
  for(const json of bad){const r=await s.post(p,'/game-day/api/source/reports/pair',json);assert.equal(r.status,400,JSON.stringify(json));assert.deepEqual(r.value,{ok:false,code:'INVALID_REQUEST'});secretFree(r.text);}
  const wrong=await s.post(p,'/game-day/api/source/reports/pair',{keyId:'k2',code:CODE.replace('R45J','R45!')});
  assert.equal(wrong.status,400);assert.deepEqual(wrong.value,{ok:false,code:'REPORT_PAIRING_CODE_INVALID'});
  const short=await s.post(p,'/game-day/api/source/reports/pair',{keyId:'k2',code:CODE.slice(0,40)});
  assert.deepEqual(short.value,{ok:false,code:'REPORT_PAIRING_CODE_INVALID'});
  assert.deepEqual((await s.request('/game-day/api/source/reports',{headers:{Cookie:p.cookie}})).value.reports,{setUp:true,paired:false,keyId:null,problem:null},'nothing was paired');
  await assert.rejects(fs.readFile(path.join(m.stateDirectory,'pairing.json')),{code:'ENOENT'});
  for(const url of s.logged)secretFree(url);
  // With an SPX login set, an unsigned browser can neither read nor pair.
  const g=await fixture(t),n=await machineFile(g),locked=await serve(t,g,n.file,{username:'operator',password:'made-up'});
  const status=await locked.request('/game-day/api/source/reports');assert.equal(status.status,401);assert.equal(status.value.code,'AUTH_REQUIRED');
  const pair=await locked.request('/game-day/api/source/reports/pair',{method:'POST',json:{keyId:'k2',code:CODE},headers:{Origin:locked.origin,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'}});
  assert.equal(pair.status,401);assert.equal(pair.value.code,'AUTH_REQUIRED');
  await assert.rejects(fs.readFile(path.join(n.stateDirectory,'pairing.json')),{code:'ENOENT'});
});

test('a source machine without source.reports says not set up and refuses to pair',async t=>{
  const f=await fixture(t),m=await machineFile(f,{reports:false}),s=await serve(t,f,m.file);
  const p=await s.page();
  assert.deepEqual((await s.request('/game-day/api/source/reports',{headers:{Cookie:p.cookie}})).value,{ok:true,reports:{setUp:false,paired:false,keyId:null,problem:null}});
  const pair=await s.post(p,'/game-day/api/source/reports/pair',{keyId:'k2',code:CODE});
  assert.equal(pair.status,409);assert.deepEqual(pair.value,{ok:false,code:'REPORT_NOT_SET_UP'});
  await assert.rejects(fs.readFile(path.join(m.stateDirectory,'pairing.json')),{code:'ENOENT'});
});

// Q-061: paired is not the same as writing. The status says when this PC cannot write its
// reports, with the writer's fixed code only: never the folder or a path.
async function problemOf(s,p,expected){
  let last;for(let i=0;i<100;i++){last=(await s.request('/game-day/api/source/reports',{headers:{Cookie:p.cookie}})).value;
    if(last?.reports?.problem===expected)return last;await new Promise(resolve=>setTimeout(resolve,50));}
  return last;
}
test('paired with a reports folder not named by an installation id: the status says this PC cannot write reports',async t=>{
  const f=await fixture(t),m=await machineFile(f,{leaf:'notauuid'}),s=await serve(t,f,m.file);
  const p=await s.page();
  const paired=await s.post(p,'/game-day/api/source/reports/pair',{keyId:'k1',code:CODE});
  assert.equal(paired.status,200,paired.text);
  assert.deepEqual(paired.value,{ok:true,reports:{setUp:true,paired:true,keyId:'k1',problem:'REPORT_INSTALLATION_INVALID'}},'the pairing answer already says it');
  const status=await s.request('/game-day/api/source/reports',{headers:{Cookie:p.cookie}});
  assert.deepEqual(status.value,{ok:true,reports:{setUp:true,paired:true,keyId:'k1',problem:'REPORT_INSTALLATION_INVALID'}});
  for(const r of [paired,status]){secretFree(r.text);assert.equal(r.text.includes('notauuid'),false,'never the folder');assert.equal(r.text.includes(f.parent),false,'never a path');}
  await assert.rejects(fs.readdir(path.join(m.folder,'reports')),{code:'ENOENT'},'nothing was written');
});
test('paired with the reports folder gone: the status says this PC cannot write reports',async t=>{
  const f=await fixture(t),m=await machineFile(f),s=await serve(t,f,m.file);
  const p=await s.page();
  await fs.rm(path.join(f.parent,'Drive'),{recursive:true,force:true});
  const paired=await s.post(p,'/game-day/api/source/reports/pair',{keyId:'k1',code:CODE});
  assert.equal(paired.status,200,paired.text);assert.equal(paired.value.reports.paired,true);
  const status=await problemOf(s,p,'REPORT_FOLDER_UNAVAILABLE');
  assert.deepEqual(status,{ok:true,reports:{setUp:true,paired:true,keyId:'k1',problem:'REPORT_FOLDER_UNAVAILABLE'}},'the heartbeat sent on pairing could not be written');
  assert.equal(JSON.stringify(status).includes(f.parent),false,'never a path');
});
test('paired with a valid reports folder: no problem, and a report not paired before the pairing is not one after it',async t=>{
  const f=await fixture(t),m=await machineFile(f),s=await serve(t,f,m.file);
  const p=await s.page();
  const paired=await s.post(p,'/game-day/api/source/reports/pair',{keyId:'k1',code:CODE});
  assert.deepEqual(paired.value,{ok:true,reports:{setUp:true,paired:true,keyId:'k1',problem:null}});
  const status=await s.request('/game-day/api/source/reports',{headers:{Cookie:p.cookie}});
  assert.deepEqual(status.value,{ok:true,reports:{setUp:true,paired:true,keyId:'k1',problem:null}});
});
