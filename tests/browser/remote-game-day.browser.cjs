'use strict';
// Q-044: Game Day from a second computer, in a real browser. The "other
// computer" is a second loopback address: Chromium reaches the stadium PC
// (127.0.0.1) through a small forwarding proxy that connects from 127.0.0.2
// (listed) or 127.0.0.3 (not listed), so the server sees that peer while the
// browser keeps the stadium PC's own Host and Origin. Through the page: the
// SPX login, approve, prepare, activate, Launch, Next and Stop; a computer
// that is not listed sees the refusal page naming only its own address.
// The real web adapter and source service on synthetic folders. SPX's own
// login page is stood in by a form with SPX's fields and session rule (the
// real SPX login for a listed computer: tests/remote-spx.test.cjs). Not a
// real second computer, Windows or the district network (Q-045).
const nodeTest=require('node:test'),{before,after}=nodeTest;
const test=(name,fn)=>nodeTest.test(name,{timeout:120000},fn);
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const net=require('node:net');
const path=require('node:path');
const crypto=require('node:crypto');
const {chromium}=require('playwright');
const express=require('express'),session=require('express-session'),exphbs=require('express-handlebars');
const {evidenceShot}=require('./evidence-shot.cjs');
const root=path.resolve(__dirname,'../..');
const evidence=process.env.PIRAIDERS_UI_EVIDENCE_DIR?path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR):path.join(root,'build','game-day-ui-browser');
const LISTED='127.0.0.2',OTHER='127.0.0.3',USER='bench-operator',PASSWORD='synthetic-password';
const browsers=[];
before(async()=>{await fs.mkdir(evidence,{recursive:true});});
after(async()=>{for(const browser of browsers)await browser.close().catch(()=>{});});

// A forwarding proxy whose outgoing connections start from `from`. Plain
// requests are forwarded with their own Host; CONNECT is tunnelled.
async function proxyFrom(t,from){
  const sockets=new Set(),seen=[];
  const server=http.createServer((req,res)=>{
    let target;try{target=new URL(req.url);}catch{res.writeHead(400);res.end();return;}
    seen.push(target.pathname);
    const headers={...req.headers};delete headers['proxy-connection'];
    const out=http.request({hostname:target.hostname,port:target.port,path:target.pathname+target.search,method:req.method,headers,localAddress:from,agent:false},answer=>{
      res.writeHead(answer.statusCode,answer.headers);answer.pipe(res);});
    out.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});req.pipe(out);
  });
  server.on('connect',(req,client,head)=>{
    const [host,port]=req.url.split(':');const upstream=net.connect({host,port:Number(port),localAddress:from},()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');upstream.write(head);upstream.pipe(client);client.pipe(upstream);});
    upstream.on('error',()=>client.destroy());client.on('error',()=>upstream.destroy());
  });
  server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));});
  return{server:'http://127.0.0.1:'+server.address().port,seen};
}
async function browserThrough(proxy){
  const executablePath=process.env.PIRAIDERS_BROWSER_EXECUTABLE;if(executablePath)assert.ok(path.isAbsolute(executablePath));
  // Playwright sends loopback through the proxy too (`<-loopback>`), so the page's own address stays 127.0.0.1.
  const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox'],proxy:{server:proxy.server}});browsers.push(browser);return browser;
}

async function stadiumPc(t){
  const {fixture,source,copy}=require('../exchange-provider-fixtures.cjs');
  const {createGameDayWeb}=require('../../scripts/lib/game-day-web.cjs');
  const {createExchangeApprovalStore}=require('../../scripts/lib/exchange-approval-store.cjs');
  const f=await fixture(t),m=source();await f.publish(m);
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
      snapshot:()=>({preparing:false,state,ready:state==='ready',windowAllowed:false,index,slideCount:2,mode:'manual',output:'none'}),
      dispatch:async action=>{seen.actions.push(action);if(action==='launch')index=0;if(action==='next')index=1;return{ok:true};}};
  };
  // The one login: SPX's username and a password set (SPX keeps it hashed; any non-empty value sets the policy).
  const prior=global.config;global.config={general:{username:USER,password:'synthetic-hashed-password'}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',path.join(root,'views'));
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
  server.on('connection',socket=>seen.peers.push(socket.remoteAddress));
  const web=createGameDayWeb({port,appRoot:f.parent,machineFile,configFile:path.join(f.parent,'config','spx.json'),runtimeFactory});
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

test('a listed computer signs in with the SPX login, prepares, activates, launches, goes Next and stops',async t=>{
  const pc=await stadiumPc(t),proxy=await proxyFrom(t,LISTED),browser=await browserThrough(proxy);
  const context=await browser.newContext({viewport:{width:1280,height:900},timezoneId:'America/Chicago'});t.after(()=>context.close());
  const page=await context.newPage(),pageErrors=[],posts=[];page.on('pageerror',error=>pageErrors.push(error.message));
  page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/game-day/api/'))posts.push(r.url().replace(/^.*\/game-day\/api\//,''));});
  // Not signed in: Game Day sends the page to the SPX login.
  await page.goto(pc.origin+'/game-day');await page.waitForURL(pc.origin+'/login');
  assert.equal(page.url(),pc.origin+'/login','the page keeps the stadium PC’s own address');
  await page.getByLabel('Username').fill(USER);await page.getByLabel('Password').fill(PASSWORD);await page.getByRole('button',{name:'Login'}).click();
  await page.waitForURL(pc.origin+'/game-day');
  await page.getByText('School year '+pc.m.schoolYear+' · 1 game · catalog '+pc.m.generationSequence,{exact:true}).waitFor({timeout:20000});
  // Q-063: the pairing code never crosses the network: no form here, only the sentence.
  await page.getByText('Pair on the stadium PC itself.',{exact:true}).waitFor();
  await page.getByText('Not paired. This PC writes no reports until it is paired.',{exact:true}).waitFor();
  assert.equal(await page.locator('#reports-pair, #reports-code, #reports-key').count(),0,'no pairing form on a remote computer');
  // Q-118: the page has nothing to approve. The acceptance pass would accept this media on
  // the service's own clock, which finds this fixture's game without times; the test
  // accepts it through the routes instead, as the pass does, outside the page's controls.
  assert.equal(await page.getByRole('button',{name:/approve|revoke|check this/i}).count(),0,'no Approve, Revoke or Check on the page');
  const accepted=await page.evaluate(async identityTuple=>{const csrf=document.querySelector('meta[name="piraiders-csrf"]').content;
    const post=(route,body)=>fetch('/game-day/api/'+route,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-PiRaiders-CSRF':csrf},body:JSON.stringify(body)}).then(r=>r.json());
    const review=await post('source/review',{identityTuple});if(!review.ok)return review.code;
    const r=await post('source/approve',{identityTuple,inspectionRevision:review.inspection.revision,productionWindow:{start:'2026-10-23T23:00:00.000Z',end:'2026-10-24T04:45:00.000Z',prewarmMinutes:15}});return r.ok?'ok':r.code;},pc.m.identityTuple);
  assert.equal(accepted,'ok');
  await page.getByRole('button',{name:'Refresh list'}).click();
  await page.getByText('Preparing reads this PC’s copy of the media; it does not change active output.',{exact:true}).waitFor();
  // Prepare, activate, Launch, Next, Stop.
  await page.getByRole('button',{name:'Prepare selected media'}).click();
  await page.getByText('Media prepared. Review it, then activate it.',{exact:true}).waitFor({timeout:20000});
  await page.getByRole('button',{name:'Activate event'}).click();
  await page.getByText('Event activated. Launch starts at slide 1.',{exact:true}).waitFor({timeout:20000});
  await page.locator('#launch:not([disabled])').waitFor();await page.locator('#launch').click();await page.getByText('Launch acknowledged.',{exact:true}).waitFor();
  await page.locator('[data-action=next]:not([disabled])').waitFor();await page.locator('[data-action=next]').click();await page.getByText('Next slide acknowledged.',{exact:true}).waitFor();
  await page.locator('#stop').click();await page.getByText('Black output acknowledged. The sender remains governed by its production window.',{exact:true}).waitFor();
  assert.deepEqual(pc.seen.actions,['launch','next','stop']);assert.equal(pc.seen.starts,1);
  assert.ok(posts.includes('source/approve')&&posts.includes('prepare')&&posts.includes('activate')&&posts.filter(p=>p==='command').length===3,posts.join(','));
  // Every connection the stadium PC saw came from the listed computer, none from the PC itself.
  assert.ok(pc.seen.peers.length>0&&pc.seen.peers.every(peer=>peer===LISTED),pc.seen.peers.join(','));
  assert.deepEqual(pageErrors,[]);
  await evidenceShot(page,path.join(evidence,'remote-game-day-stopped.png'));
});

test('a computer that is not listed sees the refusal page naming only its own address, and no Game Day answer',async t=>{
  const pc=await stadiumPc(t),proxy=await proxyFrom(t,OTHER),browser=await browserThrough(proxy);
  const context=await browser.newContext({viewport:{width:1280,height:900}});t.after(()=>context.close());const page=await context.newPage();
  const response=await page.goto(pc.origin+'/game-day');assert.equal(response.status(),403);assert.match(response.headers()['content-type'],/^text\/html/);
  assert.equal(await page.getByRole('heading',{level:1}).innerText(),'This computer is not allowed to open Game Day');
  const text=await page.locator('body').innerText();assert.ok(text.includes(OTHER),text);assert.ok(text.includes('remoteGameDay.allowedAddresses'),text);
  assert.ok(!text.includes(LISTED)&&!text.includes(pc.f.parent),'names only its own address');
  const api=await page.goto(pc.origin+'/game-day/api/state');assert.equal(api.status(),403);assert.deepEqual(await api.json(),{ok:false,code:'LOCAL_ONLY'});
  assert.ok(pc.seen.peers.length>0&&pc.seen.peers.every(peer=>peer===OTHER),pc.seen.peers.join(','));
  await page.goto(pc.origin+'/game-day');await evidenceShot(page,path.join(evidence,'remote-game-day-not-listed.png'));
});
