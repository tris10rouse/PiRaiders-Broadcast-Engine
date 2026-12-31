'use strict';
// Q-056: the pairing entry for the Scheduler's reports on a source machine's Settings
// page, in a real browser, through the real web adapter, source service and report
// writer on temporary synthetic folders. The key and the installation id are made up.
const nodeTest=require('node:test'),{before,after}=nodeTest;
const test=(name,fn)=>nodeTest.test(name,{timeout:120000},fn);
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const crypto=require('node:crypto');
const {chromium}=require('playwright');
const express=require('express'),session=require('express-session'),exphbs=require('express-handlebars');
const {evidenceShot}=require('./evidence-shot.cjs');
const root=path.resolve(__dirname,'../..');
const evidence=process.env.PIRAIDERS_UI_EVIDENCE_DIR?path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR):path.join(root,'build','game-day-ui-browser');
// The 8.7 pack README's code for k2 (made up).
const CODE='R45J YHJO JNPW A4MC SOSL LRWX 5D4Q UGZM HVHF 6YDR QKJ2 JNOG 27UA';
// The same code as the Scheduler shows it now: a last group with the key's number and a check.
const ONE=CODE+' AAFH';
const INSTALLATION='0f1e2d3c-4b5a-4968-a7b6-c5d4e3f2a1b0';
let browser;
before(async()=>{const executablePath=process.env.PIRAIDERS_BROWSER_EXECUTABLE;if(executablePath)assert.ok(path.isAbsolute(executablePath));await fs.mkdir(evidence,{recursive:true});browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox']});});
after(()=>browser?.close());

async function realPage(t,{width,height,leaf=INSTALLATION,intercept,reports=true}={}){
  const {fixture,copy}=require('../exchange-provider-fixtures.cjs');
  const {createGameDayWeb}=require('../../scripts/lib/game-day-web.cjs');
  const f=await fixture(t);
  await fs.mkdir(path.join(f.parent,'config'),{recursive:true});await fs.writeFile(path.join(f.parent,'config','spx.json'),'{}');
  const folder=path.join(f.parent,'Drive','From Engine',leaf);await fs.mkdir(folder,{recursive:true});
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,runtimeRoot:path.join(f.parent,'runtime'),
    caspar:{executable:path.join(f.parent,'components','casparcg.exe'),cwd:path.join(f.parent,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,approvalDirectory:path.join(f.parent,'private','approvals'),
      approvalStoreId:crypto.randomUUID(),expectedCanonicalRoot:f.config.sourceRoot,binding:copy(f.config.binding),...(reports?{reports:{folder,stateDirectory:'private/reports'}}:{})}};
  const machineFile=path.join(f.parent,'machine-'+crypto.randomUUID()+'.json');await fs.writeFile(machineFile,JSON.stringify(raw));
  const prior=global.config;global.config={general:{username:'',password:''}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',path.join(root,'views'));
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
  const web=createGameDayWeb({port,appRoot:f.parent,machineFile,configFile:path.join(f.parent,'config','spx.json')});
  app.use(express.static(path.join(root,'static')));
  app.use(web.guard);app.use(session({secret:'synthetic-pairing-browser',resave:false,saveUninitialized:false}));app.use(web.router);
  const context=await browser.newContext({viewport:{width,height}}),page=await context.newPage();const pageErrors=[],answers=[];
  page.on('pageerror',error=>pageErrors.push(error.message));page.on('response',r=>{if(r.url().includes('/game-day/api/'))answers.push(r.text().catch(()=>''));});
  t.after(async()=>{await context.close();await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;});
  if(intercept)await intercept(page);
  await page.goto('http://127.0.0.1:'+port+'/game-day/settings#this-pc');
  return{page,pageErrors,answers,stateDirectory:path.join(f.parent,'private','reports'),drive:path.join(f.parent,'Drive'),parent:f.parent};
}
function codeFree(text){const bare=CODE.replace(/ /g,'');for(const needle of [CODE,bare,bare.toLowerCase()])assert.equal(text.includes(needle),false,'the code is never shown or answered');}

async function pairFlow(t,{width,height,shot}){
  const {page,pageErrors,answers,stateDirectory}=await realPage(t,{width,height});
  const status=page.locator('#reports-status');
  await page.getByText('Not paired. This PC writes no reports until it is paired.',{exact:true}).waitFor({timeout:20000});
  // A code from an older Scheduler carries no key number: only then is it asked for, focus on the field.
  assert.equal(await page.getByLabel('Key number').isVisible(),false,'no key number to enter');
  await page.getByLabel('Pairing code').fill(CODE);await page.getByRole('button',{name:'Pair this PC'}).click();
  await page.getByText('This code is from an older Scheduler. Type the key number shown with it too, like k1.',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'reports-key');
  await page.getByLabel('Key number').fill('two');
  await page.getByRole('button',{name:'Pair this PC'}).click();
  await page.getByText('Type the key number the Scheduler shows with the code, like k1.',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'reports-key');
  assert.equal(await page.getByLabel('Key number').getAttribute('aria-invalid'),'true');
  // A wrong code is refused by the server; nothing is paired.
  await page.getByLabel('Pairing code').fill(ONE.replace('R45J','R45K'));
  await page.getByRole('button',{name:'Pair this PC'}).click();
  await page.getByText('That code was not accepted. Check it against the Scheduler’s Pair… window for this PC, or press Pair again… there for a new one.',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('Key number').isVisible(),false,'a new code never needs the key number');
  assert.equal(await status.textContent(),'Not paired. This PC writes no reports until it is paired.');
  await assert.rejects(fs.readFile(path.join(stateDirectory,'pairing.json')),{code:'ENOENT'});
  // The right code, typed with the keyboard: the page shows only that it is paired, and the field is cleared.
  await page.getByLabel('Pairing code').fill('');await page.getByLabel('Pairing code').focus();await page.keyboard.type(ONE.toLowerCase());
  await page.keyboard.press('Enter');
  await page.getByText('Paired. This PC writes its reports for the Scheduler.',{exact:true}).waitFor();
  assert.equal(await page.locator('#reports-message').textContent(),'Paired. The code was kept on this PC and is not shown again.');
  assert.equal(await page.getByLabel('Pairing code').inputValue(),'');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'reports-status');
  // A paired PC keeps the form behind Pair again…, so a typed key can't replace a working one by accident.
  assert.equal(await page.locator('#reports-pair').isVisible(),false);
  await page.getByRole('button',{name:'Pair again…',exact:true}).click();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'reports-code');
  assert.equal(await page.getByRole('button',{name:'Pair again',exact:true}).count(),1,'pairing again replaces the key');
  assert.equal(JSON.parse(await fs.readFile(path.join(stateDirectory,'pairing.json'),'utf8')).keyId,'k2');
  if(width<=420){
    const widths=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));
    assert.ok(widths.scroll<=widths.client,'no sideways scrolling: '+JSON.stringify(widths));
  }
  await page.locator('#reports-heading').scrollIntoViewIfNeeded();
  await evidenceShot(page,path.join(evidence,shot));
  // A reload reads only paired; the code is nowhere on the page.
  await page.reload();
  await page.getByText('Paired. This PC writes its reports for the Scheduler.',{exact:true}).waitFor({timeout:20000});
  codeFree(await page.content());
  for(const text of await Promise.all(answers))codeFree(text);
  assert.deepEqual(pageErrors,[]);
}
test('source machine: pair with the scheduler once, then only paired shows (desktop)',t=>pairFlow(t,{width:1280,height:900,shot:'game-day-report-pairing.png'}));
test('source machine at 390 px: the pairing entry fits without sideways scrolling',t=>pairFlow(t,{width:390,height:844,shot:'game-day-report-pairing-390.png'}));

// The Scheduler's list says the code is another playback system's: refused, in words that say what to do.
for(const [width,height,shot] of [[1280,900,'game-day-report-pairing-other.png'],[390,844,'game-day-report-pairing-other-390.png']])
test('a code made for another playback system is refused and says what to do ('+width+' px)',async t=>{
  const {page,pageErrors,stateDirectory,drive}=await realPage(t,{width,height});
  const {checkOf}=require('../../scripts/lib/paired-systems.cjs'),{readPairingCode}=require('../../scripts/lib/exchange-pairing-code.cjs'),{decodePairingCode}=require('../../scripts/lib/exchange-report.cjs');
  const read=readPairingCode(ONE),installationId=crypto.randomUUID();
  await fs.writeFile(path.join(drive,'From Engine','paired.json'),JSON.stringify({contractVersion:'piraiders-paired/1',systems:[{installationId,boardKey:'BD0021',name:'Test PC',kind:'NDI Playback Engine',keyId:read.keyId,
    check:checkOf(decodePairingCode(read.code),installationId,read.keyId).toString('hex')}]}));
  await page.getByText('Not paired. This PC writes no reports until it is paired.',{exact:true}).waitFor({timeout:20000});
  await page.getByLabel('Pairing code').fill(ONE);await page.keyboard.press('Enter');
  await page.getByText('That code is for another playback system than the one this PC is set up as.').waitFor();
  assert.match(await page.locator('#reports-message').textContent(),/run Setup-PiRaiders\.cmd in PiRaiders’ folder and choose the right one\.$/);
  await assert.rejects(fs.readFile(path.join(stateDirectory,'pairing.json')),{code:'ENOENT'});
  if(width<=420)assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true);
  await page.locator('#reports-heading').scrollIntoViewIfNeeded();await evidenceShot(page,path.join(evidence,shot));
  assert.deepEqual(pageErrors,[]);
});
test('a PC set up before Pair… says to choose its playback system in Setup',async t=>{
  const {page,pageErrors}=await realPage(t,{width:1280,height:900,reports:false});
  await page.getByText('This PC is not set up as one of the Scheduler’s playback systems yet, so it gets no games. Press Pair… for it in the Scheduler, then run Setup-PiRaiders.cmd in PiRaiders’ folder and choose it there.',{exact:true}).waitFor({timeout:20000});
  assert.equal(await page.locator('#reports-pair').isVisible(),false);
  await page.locator('#reports-heading').scrollIntoViewIfNeeded();await evidenceShot(page,path.join(evidence,'game-day-report-pairing-not-set-up.png'));
  assert.deepEqual(pageErrors,[]);
});

// A code from an older Scheduler: the page asks for its key number, sends both and pairs.
test('source machine: a 13-group code from an older Scheduler pairs with its key number',async t=>{
  const {page,pageErrors,stateDirectory}=await realPage(t,{width:1280,height:900});
  await page.getByText('Not paired. This PC writes no reports until it is paired.',{exact:true}).waitFor({timeout:20000});
  await page.getByLabel('Pairing code').fill(CODE);await page.keyboard.press('Enter');
  await page.getByLabel('Key number').waitFor();await page.getByLabel('Key number').fill(' K2 ');await page.keyboard.press('Enter');
  await page.getByText('Paired. This PC writes its reports for the Scheduler.',{exact:true}).waitFor({timeout:20000});
  assert.equal(JSON.parse(await fs.readFile(path.join(stateDirectory,'pairing.json'),'utf8')).keyId,'k2');
  await page.getByRole('button',{name:'Pair again…',exact:true}).click();
  assert.equal(await page.getByLabel('Key number').isVisible(),false,'not asked for again');
  assert.deepEqual(pageErrors,[]);
});

// Q-062: a correct code pasted with a trailing tab, a tab inside and a line break pairs.
// The page sends the code without whitespace; the route still refuses control characters.
test('source machine: a correct code pasted with tabs and a line break pairs',async t=>{
  const {page,pageErrors,answers,stateDirectory}=await realPage(t,{width:1280,height:900});
  await page.getByText('Not paired. This PC writes no reports until it is paired.',{exact:true}).waitFor({timeout:20000});
  const sent=[];page.on('request',r=>{if(r.url().endsWith('/game-day/api/source/reports/pair'))sent.push(r.postData());});
  const pasted='\t'+ONE.replace(' ','\t').replace(' ','\r\n')+'\t\r\n';
  await page.getByLabel('Pairing code').focus();
  await page.evaluate(text=>{const input=document.getElementById('reports-code');const data=new DataTransfer();data.setData('text/plain',text);
    const event=new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true});if(input.dispatchEvent(event))input.setRangeText(text,input.selectionStart,input.selectionEnd,'end');},pasted);
  assert.ok((await page.getByLabel('Pairing code').inputValue()).includes('\t'),'the field holds the pasted tab');
  await page.getByRole('button',{name:'Pair this PC'}).click();
  await page.getByText('Paired. This PC writes its reports for the Scheduler.',{exact:true}).waitFor({timeout:20000});
  assert.equal(JSON.parse(await fs.readFile(path.join(stateDirectory,'pairing.json'),'utf8')).keyId,'k2');
  assert.equal(sent.length,1);
  assert.deepEqual(JSON.parse(sent[0]),{code:ONE.replace(/ /g,'')},'sent with no whitespace');
  for(const text of await Promise.all(answers))codeFree(text);
  assert.deepEqual(pageErrors,[]);
});

// Q-061: paired is not the same as writing. A PC that cannot write its reports says so,
// with the reason and the first thing to do; never the folder or a path.
async function cannotWrite(t,{leaf,removeDrive,words,shot}){
  const {page,pageErrors,answers,drive,parent}=await realPage(t,{width:1280,height:900,leaf});
  await page.getByText('Not paired. This PC writes no reports until it is paired.',{exact:true}).waitFor({timeout:20000});
  if(removeDrive)await fs.rm(drive,{recursive:true,force:true});
  await page.getByLabel('Pairing code').fill(ONE);
  await page.getByRole('button',{name:'Pair this PC'}).click();
  const expected='Paired, but this PC cannot write reports: '+words;
  await page.getByText(expected,{exact:true}).waitFor({timeout:20000});
  assert.equal(await page.getByText('This PC writes its reports for the Scheduler.').count(),0,'never claims it writes reports');
  await page.locator('#reports-heading').scrollIntoViewIfNeeded();
  await evidenceShot(page,path.join(evidence,shot));
  await page.reload();
  await page.getByText(expected,{exact:true}).waitFor({timeout:20000});
  const content=await page.content();codeFree(content);assert.equal(content.includes(parent),false,'never a path');
  for(const text of await Promise.all(answers)){codeFree(text);assert.equal(text.includes(parent),false,'never a path');}
  assert.deepEqual(pageErrors,[]);
}
test('source machine: paired, but the reports folder is not named by an installation id',t=>cannotWrite(t,{leaf:'notauuid',
  words:'the reports folder does not belong to this PC. Set this PC up again with the folder the Scheduler made for it, then restart PiRaiders.',shot:'game-day-report-installation-invalid.png'}));
test('source machine: paired, but the reports folder is gone',t=>cannotWrite(t,{removeDrive:true,
  words:'the reports folder cannot be reached. Check that Google Drive for desktop is running and signed in.',shot:'game-day-report-folder-unavailable.png'}));

// Q-061 review: every mapped code, the fallback, an unpaired answer, recovery and an access
// error, with the reports answer played by the test (the rest of the page is real).
const WORDS={
  REPORT_INSTALLATION_INVALID:'the reports folder does not belong to this PC. Set this PC up again with the folder the Scheduler made for it, then restart PiRaiders.',
  REPORT_FOLDER_UNAVAILABLE:'the reports folder cannot be reached. Check that Google Drive for desktop is running and signed in.',
  REPORT_STORAGE_FULL:'this PC’s disk is full. Free some space; the next report is written by itself.',
  REPORT_STATE_IO_FAILED:'this PC cannot save its own report file. Check that this Windows account can write to PiRaiders’ folders.',
  REPORT_WRITER_CLOSED:'PiRaiders is closing. Open it again from its icon.',
  REPORT_WRITE_FAILED:'the last report could not be copied into the reports folder. Check that Google Drive for desktop is running and signed in.',
  REPORT_TIME_INVALID:'the last report was not complete, so it was not written. The next one is written by itself.',
  REPORT_SOMETHING_NEW:'the last report was not written. The next one is tried by itself.'};
const WRITES='Paired. This PC writes its reports for the Scheduler.';
async function played(t,{stateAnswer}={}){
  const play={reports:{setUp:true,paired:true,keyId:'k1',problem:null},state:null,reads:0};
  const {page,pageErrors}=await realPage(t,{width:1280,height:900,intercept:async p=>{
    await p.route('**/game-day/api/source/reports',route=>{play.reads++;return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:true,reports:play.reports})});});
    if(stateAnswer)await p.route('**/game-day/api/outputs',route=>play.state?route.fulfill({status:401,contentType:'application/json',body:JSON.stringify(play.state)}):route.continue());
  }});
  return{page,pageErrors,play,status:page.locator('#reports-status')};
}
test('source machine: each fixed reports problem has its own sentence; any other code the plain fallback',async t=>{
  const {page,pageErrors,play,status}=await played(t);
  for(const[code,words]of Object.entries(WORDS)){
    play.reports={setUp:true,paired:true,keyId:'k1',problem:code};await page.reload();
    await page.getByText('Paired, but this PC cannot write reports: '+words,{exact:true}).waitFor({timeout:20000});
    assert.equal(await status.getAttribute('data-tone'),'attention',code);
  }
  assert.deepEqual(pageErrors,[]);
});
test('source machine: the reports state is read again; a fixed folder shows as writing, an unpaired answer drops the problem',async t=>{
  const {page,pageErrors,play,status}=await played(t);
  play.reports={setUp:true,paired:true,keyId:'k1',problem:'REPORT_FOLDER_UNAVAILABLE'};await page.reload();
  await page.getByText('Paired, but this PC cannot write reports: '+WORDS.REPORT_FOLDER_UNAVAILABLE,{exact:true}).waitFor({timeout:20000});
  // The folder is back and a report was written: the next read (every 5 s) shows it, no reload.
  play.reports={setUp:true,paired:true,keyId:'k1',problem:null};
  await page.getByText(WRITES,{exact:true}).waitFor({timeout:12000});
  assert.equal(await status.getAttribute('data-tone'),'');
  // An unpaired answer never keeps an earlier problem.
  play.reports={setUp:true,paired:true,keyId:'k1',problem:'REPORT_STORAGE_FULL'};
  await page.getByText('Paired, but this PC cannot write reports: '+WORDS.REPORT_STORAGE_FULL,{exact:true}).waitFor({timeout:12000});
  play.reports={setUp:true,paired:false,keyId:null,problem:'REPORT_STORAGE_FULL'};
  await page.getByText('Not paired. This PC writes no reports until it is paired.',{exact:true}).waitFor({timeout:12000});
  assert.equal(await status.getAttribute('data-tone'),'','no problem kept for an unpaired PC');
  assert.deepEqual(pageErrors,[]);
});
test('source machine: after a sign-in answer the reports state is not read again',async t=>{
  const {page,play}=await played(t,{stateAnswer:true});
  await page.getByText(WRITES,{exact:true}).waitFor({timeout:20000});
  play.state={ok:false,code:'AUTH_REQUIRED'};
  await page.locator('#connection').getByText('Sign-in required',{exact:true}).waitFor({timeout:10000});
  const reads=play.reads;
  await page.waitForTimeout(7000);
  assert.equal(play.reads,reads,'no reports read after the sign-in answer');
});
