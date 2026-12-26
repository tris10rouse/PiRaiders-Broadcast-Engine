'use strict';
// Q-044: Game Day from a second computer, in a real browser. The "other
// computer" is a second loopback address: Chromium reaches the stadium PC
// (127.0.0.1) through a small forwarding proxy that connects from 127.0.0.2
// (listed) or 127.0.0.3 (not listed), so the server sees that peer while the
// browser keeps the stadium PC's own Host and Origin. Through the page: the
// SPX login, Start (Q-126: accepted by itself, one press), Launch, Next and Stop; a computer
// that is not listed sees the refusal page naming only its own address.
// The real web adapter and source service on synthetic folders. SPX's own
// login page is stood in by a form with SPX's fields and session rule (the
// real SPX login for a listed computer: tests/remote-spx.test.cjs). Not a
// real second computer, Windows or the district network (Q-045). The proxy
// and its failure words (Q-137): tests/browser/loopback-proxy.cjs.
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
// Q-137: the proxy, and a page load that fails says what the proxy saw.
const {proxyFrom,gotoThrough}=require('./loopback-proxy.cjs');
const root=path.resolve(__dirname,'../..');
const evidence=process.env.PIRAIDERS_UI_EVIDENCE_DIR?path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR):path.join(root,'build','game-day-ui-browser');
const LISTED='127.0.0.2',OTHER='127.0.0.3',USER='bench-operator',PASSWORD='synthetic-password';
const browsers=[];
before(async()=>{await fs.mkdir(evidence,{recursive:true});});
after(async()=>{for(const browser of browsers)await browser.close().catch(()=>{});});

async function browserThrough(proxy){
  const executablePath=process.env.PIRAIDERS_BROWSER_EXECUTABLE;if(executablePath)assert.ok(path.isAbsolute(executablePath));
  // Playwright sends loopback through the proxy too (`<-loopback>`), so the page's own address stays 127.0.0.1.
  const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox'],proxy:{server:proxy.server}});browsers.push(browser);return browser;
}

async function stadiumPc(t,{networkInterfaces}={}){
  const {fixture,copy}=require('../exchange-provider-fixtures.cjs');
  const {timedSource,beforeGame,stillOutputs}=require('./source-acceptance.cjs');
  const {createGameDayWeb}=require('../../scripts/lib/game-day-web.cjs');
  const {createExchangeApprovalStore}=require('../../scripts/lib/exchange-approval-store.cjs');
  // Q-126: a game with times; the acceptance pass accepts it on an injected clock.
  const f=await fixture(t),m=timedSource();await f.publish(m);
  await fs.mkdir(path.join(f.parent,'config'),{recursive:true});await fs.writeFile(path.join(f.parent,'config','spx.json'),'{}');
  // Reports set up (Q-063): a remote computer sees only "Pair on the stadium PC itself."
  const reportFolder=path.join(f.parent,'Drive','From Engine','0f1e2d3c-4b5a-4968-a7b6-c5d4e3f2a1b0');await fs.mkdir(reportFolder,{recursive:true});
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,runtimeRoot:path.join(f.parent,'runtime'),
    caspar:{executable:path.join(f.parent,'components','casparcg.exe'),cwd:path.join(f.parent,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,approvalDirectory:path.join(f.parent,'private','approvals'),
      approvalStoreId:crypto.randomUUID(),expectedCanonicalRoot:f.config.sourceRoot,binding:copy(f.config.binding),reports:{folder:reportFolder,stateDirectory:'private/reports'}},
    remoteGameDay:{allowedAddresses:[LISTED]}};
  const machineFile=path.join(f.parent,'machine-'+crypto.randomUUID()+'.json');await fs.writeFile(machineFile,JSON.stringify(raw));
  await fs.mkdir(path.dirname(raw.source.approvalDirectory),{recursive:true});
  assert.equal((await createExchangeApprovalStore().initialize(raw.source.approvalDirectory,raw.source.approvalStoreId)).ok,true);
  const seen={actions:[],starts:0,peers:[]};
  const runtimeFactory=async(profile,options)=>{
    await options.preparedMedia.initial({privateRoots:options.privateRoots});
    let state='prepared',index=null;
    return{candidateAdmissionToken:()=>options.preparedMedia.admissionToken(),start:async()=>{seen.starts++;state='ready';},close:async()=>{state='closed';options.preparedMedia.close();},
      snapshot:()=>({preparing:false,state,ready:state==='ready',windowAllowed:true,index,slideCount:2,mode:'manual',output:'none'}),
      dispatch:async action=>{seen.actions.push(action);if(action==='launch')index=0;if(action==='next')index=1;if(action==='stop')index=null;return{ok:true};}};
  };
  // The one login: SPX's username and a password set (SPX keeps it hashed; any non-empty value sets the policy).
  const prior=global.config;global.config={general:{username:USER,password:'synthetic-hashed-password'}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',path.join(root,'views'));
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
  server.on('connection',socket=>seen.peers.push(socket.remoteAddress));
  const web=createGameDayWeb({port,appRoot:f.parent,machineFile,configFile:path.join(f.parent,'config','spx.json'),runtimeFactory,startOpener:stillOutputs,sourceAcceptance:beforeGame(),...(networkInterfaces?{networkInterfaces}:{})});
  app.use(express.static(path.join(root,'static')));
  app.use(web.guard);app.use(session({secret:'synthetic-remote-browser',resave:false,saveUninitialized:false}));
  // Stand-in for SPX's login page and form (GET /login, POST /): SPX's field names and session rule.
  app.get('/login',(req,res)=>res.type('html').send('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>SPX login</title></head><body><form method="post" action="/">'+
    '<label>Username <input name="username" autocomplete="username"></label><label>Password <input name="password" type="password" autocomplete="current-password"></label><button type="submit">Login</button></form></body></html>'));
  app.post('/',express.urlencoded({extended:false,limit:'2kb'}),(req,res)=>{if(req.body.username===USER&&req.body.password===PASSWORD)req.session.user=USER;res.redirect(req.session.user===USER?'/game-day':'/login');});
  app.use(web.router);
  t.after(async()=>{await web.close();server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));global.config=prior;});
  return{m,f,seen,origin:'http://127.0.0.1:'+port};
}

test('a listed computer signs in with the SPX login, starts a ready game with one press in Settings, plays, goes Next and stops',async t=>{
  const pc=await stadiumPc(t),proxy=await proxyFrom(t,LISTED),browser=await browserThrough(proxy);
  const context=await browser.newContext({viewport:{width:1280,height:900},timezoneId:'America/Chicago'});t.after(()=>context.close());
  const page=await context.newPage(),pageErrors=[],posts=[];page.on('pageerror',error=>pageErrors.push(error.message));
  page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/game-day/api/'))posts.push(r.url().replace(/^.*\/game-day\/api\//,''));});
  // The browser's day is the game's, so Settings offers it as today's.
  await page.clock.setFixedTime('2026-10-01T18:00:00Z');
  // Not signed in: Game Day sends the page to the SPX login.
  await gotoThrough(page,proxy,pc.origin+'/game-day');await page.waitForURL(pc.origin+'/login');
  assert.equal(page.url(),pc.origin+'/login','the page keeps the stadium PC’s own address');
  await page.getByLabel('Username').fill(USER);await page.getByLabel('Password').fill(PASSWORD);await page.getByRole('button',{name:'Login'}).click();
  await page.waitForURL(pc.origin+'/game-day');
  await page.waitForFunction(name=>document.querySelector('#game-select').textContent.startsWith(name),pc.m.event.displayName,{timeout:20000});
  // Q-063: the pairing code never crosses the network: no form here, only the sentence.
  await page.locator('header.pr-tabs').getByRole('link',{name:'Settings',exact:true}).click();await page.waitForURL(pc.origin+'/game-day/settings');
  await page.getByRole('link',{name:'This PC',exact:true}).click();
  await page.getByText('Pair on the stadium PC itself.',{exact:true}).waitFor();
  await page.getByText('Not paired. This PC writes no reports until it is paired.',{exact:true}).waitFor();
  assert.equal(await page.locator('#reports-pair, #reports-code, #reports-key').count(),0,'no pairing form on a remote computer');
  // Q-136: the remote Game Day line is for the stadium PC's own page only.
  assert.equal(await page.locator('#remote-section, #remote-game-day').count(),0,'no remote Game Day line on a remote computer');
  await page.locator('header.pr-tabs').getByRole('link',{name:'Game Day',exact:true}).click();await page.waitForURL(pc.origin+'/game-day');
  // Q-118, Q-126: nothing to approve or prepare. The acceptance pass accepted the game
  // (the page's own refresh), its media loaded by itself, and one press starts it.
  assert.equal(await page.getByRole('button',{name:/approve|revoke|check this|prepare|activate|discard/i}).count(),0,'no Approve, Revoke, Check, Prepare, Activate or Discard on the page');
  await page.waitForFunction(()=>document.getElementById('game-label').textContent==='Ready.',null,{timeout:20000});
  await page.goto(pc.origin+'/game-day/settings#ndi-outputs');await page.getByRole('button',{name:'Start NDI output now for '+pc.m.event.displayName,exact:true}).click();await page.getByText('Started. Play its media on Game Day.',{exact:true}).waitFor({timeout:20000});
  await page.goto(pc.origin+'/game-day');await page.locator('[data-play]:enabled').click();const output=page.locator('.output[data-output="1"]');await output.getByText('Plays on this page',{exact:true}).waitFor();
  await output.getByRole('button',{name:'Next on Output 1'}).click();await page.locator('#notice').getByText('Next picture on Output 1.',{exact:true}).waitFor();
  await page.locator('#stop').click();await page.locator('.pr-said').getByText('Every output is black.',{exact:true}).waitFor();
  assert.deepEqual(pc.seen.actions,['launch','next','stop']);assert.equal(pc.seen.starts,1);
  assert.ok(posts.filter(p=>p==='start').length===1&&posts.filter(p=>p==='command').length===3,posts.join(','));
  assert.ok(posts.every(p=>/^(source\/(refresh|events)|start|command)$/.test(p)),'the page itself reviewed, approved, revoked, prepared and activated nothing: '+posts.join(','));
  // Every connection the stadium PC saw came from the listed computer, none from the PC itself.
  assert.ok(pc.seen.peers.length>0&&pc.seen.peers.every(peer=>peer===LISTED),pc.seen.peers.join(','));
  assert.deepEqual(pageErrors,[]);
  await evidenceShot(page,path.join(evidence,'remote-game-day-stopped.png'));
});

test('a computer that is not listed sees the refusal page naming only its own address, and no Game Day answer',async t=>{
  const pc=await stadiumPc(t),proxy=await proxyFrom(t,OTHER),browser=await browserThrough(proxy);
  const context=await browser.newContext({viewport:{width:1280,height:900}});t.after(()=>context.close());const page=await context.newPage();
  const response=await gotoThrough(page,proxy,pc.origin+'/game-day');assert.equal(response.status(),403);assert.match(response.headers()['content-type'],/^text\/html/);
  assert.equal(await page.getByRole('heading',{level:1}).innerText(),'This computer is not allowed to open Game Day');
  const text=await page.locator('body').innerText();assert.ok(text.includes(OTHER),text);assert.ok(text.includes('remoteGameDay.allowedAddresses'),text);
  assert.ok(!text.includes(LISTED)&&!text.includes(pc.f.parent),'names only its own address');
  const api=await gotoThrough(page,proxy,pc.origin+'/game-day/api/state');assert.equal(api.status(),403);assert.deepEqual(await api.json(),{ok:false,code:'LOCAL_ONLY'});
  assert.ok(pc.seen.peers.length>0&&pc.seen.peers.every(peer=>peer===OTHER),pc.seen.peers.join(','));
  await gotoThrough(page,proxy,pc.origin+'/game-day');await evidenceShot(page,path.join(evidence,'remote-game-day-not-listed.png'));
});

// Q-136: started from its icon, PiRaiders has no console, so the stadium PC's
// own Settings page carries the line Launch printed there: the address to open
// from a listed computer (this PC's own address, a documentation stand-in here).
test('the stadium PC itself sees the address to open from a listed computer under Settings › This PC',async t=>{
  const interfaces={lo:[{address:'127.0.0.1',family:'IPv4',internal:true}],lan:[{address:'198.51.100.7',family:'IPv4',internal:false}]};
  const pc=await stadiumPc(t,{networkInterfaces:()=>interfaces});
  const executablePath=process.env.PIRAIDERS_BROWSER_EXECUTABLE;
  const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox']});browsers.push(browser);
  for(const width of [1440,390]){
    const context=await browser.newContext({viewport:{width,height:900}});t.after(()=>context.close());
    const page=await context.newPage(),pageErrors=[];page.on('pageerror',error=>pageErrors.push(error.message));
    await page.goto(pc.origin+'/game-day');await page.waitForURL(pc.origin+'/login');
    await page.getByLabel('Username').fill(USER);await page.getByLabel('Password').fill(PASSWORD);await page.getByRole('button',{name:'Login'}).click();
    await page.waitForURL(pc.origin+'/game-day');
    await page.goto(pc.origin+'/game-day/settings#this-pc');
    const section=page.locator('#remote-section');await section.getByRole('heading',{name:'Game Day from another computer'}).waitFor();
    assert.equal(await page.locator('#remote-game-day').innerText(),'Remote Game Day: on a listed computer, open http://198.51.100.7:'+new URL(pc.origin).port+'/game-day and sign in with the SPX login.');
    const box=await section.boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<=width+1,'the section fits the window at '+width+' px');
    assert.deepEqual(pageErrors,[]);
    await evidenceShot(page,path.join(evidence,'remote-game-day-line-'+width+'.png'));
  }
});
