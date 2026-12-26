'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {evidenceShot}=require('./evidence-shot.cjs');
const {chromium}=require('playwright');
const {fixture}=require('../fixtures/game-day-spx.cjs');
let browser;
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.PIRAIDERS_BROWSER_EXECUTABLE?{executablePath:process.env.PIRAIDERS_BROWSER_EXECUTABLE}:{}),args:['--no-sandbox']});});
after(()=>browser?.close());
test('actual SPX Game Day page executes under CSP, reports real preparation failure and preserves native workspace',{timeout:45000},async t=>{
 const f=await fixture(t),context=await browser.newContext({viewport:{width:1440,height:1000}});t.after(()=>context.close());const page=await context.newPage(),errors=[],csp=[];
 page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(/violates.*Content Security Policy|Refused to.*(?:script|style)/i.test(message.text()))csp.push(message.text());});
 const response=await page.goto(f.origin+'/game-day');assert.equal(response.status(),200);await page.locator('#notice').getByText('One event on this PC could not be read. Correct it, then read the events again.',{exact:true}).waitFor();assert.deepEqual(await page.locator('#game-select option').allTextContents(),['Synthetic football','Rehearsal media']);await page.locator('.item').waitFor();
 await page.goto(f.origin+'/game-day/settings#ndi-outputs');await page.getByRole('button',{name:'Start NDI output now for Synthetic football',exact:true}).click();await page.locator('#start-message').getByText(/^The media could not be prepared\./).waitFor();assert.equal(f.child.pid,f.pid);assert.equal(f.child.exitCode,null);assert.deepEqual(errors,[]);assert.deepEqual(csp,[]);
 const artifacts=path.resolve(__dirname,'../../build/browser-artifacts');await fs.mkdir(artifacts,{recursive:true});await evidenceShot(page,path.join(artifacts,'actual-spx-game-day-preparation-failure.png'));
 await page.locator('header.pr-tabs').getByRole('link',{name:'Settings',exact:true}).click();await page.waitForURL('**/game-day/settings');await page.getByRole('link',{name:'Advanced',exact:true}).click();await page.getByRole('link',{name:'SPX projects and rundowns',exact:true}).click();await page.waitForURL('**/shows');assert.equal(f.child.pid,f.pid);assert.equal(f.child.exitCode,null);assert.match(await page.locator('body').innerText(),/Bench|SPX/);
 await page.goto(f.origin+'/game-day');await page.waitForFunction(()=>document.querySelector('#game-select').textContent.includes('Synthetic football'));assert.deepEqual(errors,[]);assert.deepEqual(csp,[]);
});


test('actual SPX UI starts an event, fully decoded, outside prewarm with a throwing native boundary',{timeout:45000},async t=>{
 const f=await fixture(t,{softwareSuccess:true}),context=await browser.newContext({viewport:{width:1440,height:1000}});t.after(()=>context.close());const page=await context.newPage(),errors=[],csp=[];page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(/violates.*Content Security Policy|Refused to.*(?:script|style)/i.test(message.text()))csp.push(message.text());});
 await page.goto(f.origin+'/game-day');await page.waitForFunction(()=>document.querySelector('#game-select').textContent.includes('Synthetic football'));
 await page.goto(f.origin+'/game-day/settings#ndi-outputs');const start=page.getByRole('button',{name:'Start NDI output now for Synthetic football',exact:true});await start.click();await page.locator('#start-message').getByText('Started. Play its media on Game Day.',{exact:true}).waitFor();
 await page.goto(f.origin+'/game-day');await page.locator('#game-state').getByText(/^Ready\. Its outputs turn on when its window opens at /).waitFor();assert.equal(await page.locator('[data-play]').isDisabled(),true);assert.equal(f.child.pid,f.pid);assert.equal(f.child.exitCode,null);assert.equal(await fs.stat(f.nativeMarker).then(()=>true,()=>false),false);
 const artifacts=path.resolve(__dirname,'../../build/browser-artifacts');await fs.mkdir(artifacts,{recursive:true});await evidenceShot(page,path.join(artifacts,'actual-spx-game-day-prepared-waiting.png'));
 await fs.writeFile(f.mediaFile,'corrupt source candidate');await page.goto(f.origin+'/game-day/settings#ndi-outputs');await start.click();await page.locator('#start-message').getByText(/^The media could not be prepared\./).waitFor();
 await page.goto(f.origin+'/game-day');await page.locator('#game-state').getByText(/^Ready\. Its outputs turn on when its window opens at /).waitFor();assert.equal(f.child.exitCode,null);assert.equal(await fs.stat(f.nativeMarker).then(()=>true,()=>false),false);assert.deepEqual(errors,[]);assert.deepEqual(csp,[]);
});

// Q-038: the real SPX app opened by the host name `localhost` (as SPX's own
// welcome page or a typed address would) is still refused, and the browser
// shows a small plain page naming the one address that works, not raw JSON.
test('actual SPX Game Day opened through localhost shows the fixed refusal page with the numeric address',{timeout:45000},async t=>{
 const f=await fixture(t),port=new URL(f.origin).port,address=f.origin+'/game-day',context=await browser.newContext({viewport:{width:1440,height:1000}});t.after(()=>context.close());const page=await context.newPage(),errors=[],csp=[];
 page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(/violates.*Content Security Policy|Refused to/i.test(message.text()))csp.push(message.text());});
 const response=await page.goto('http://localhost:'+port+'/game-day');assert.equal(response.status(),403);assert.match(response.headers()['content-type'],/^text\/html/);
 assert.equal(await page.title(),'Game Day: open this address');assert.equal(await page.getByRole('heading',{level:1}).innerText(),'Open Game Day at this address');
 const link=page.getByRole('link',{name:address,exact:true});assert.equal(await link.getAttribute('href'),address);const text=await page.locator('body').innerText();
 assert.ok(text.includes(address));assert.ok(!/localhost|LOCAL_ONLY|"ok"/.test(text),text);assert.deepEqual(await context.cookies('http://localhost:'+port),[]);
 const artifacts=path.resolve(__dirname,'../../build/browser-artifacts');await fs.mkdir(artifacts,{recursive:true});await evidenceShot(page,path.join(artifacts,'actual-spx-game-day-localhost-refused.png'));
 const api=await page.goto('http://localhost:'+port+'/game-day/api/state');assert.equal(api.status(),403);assert.deepEqual(await api.json(),{ok:false,code:'LOCAL_ONLY'});
 await page.goto(address);await page.waitForFunction(()=>document.querySelector('#game-select')!==null);assert.deepEqual(errors,[]);assert.deepEqual(csp,[]);
});

test('an SPX rundown opens ready to use when the settings file has no choice about playing by itself, as a new setup has',{timeout:45000},async t=>{
 const f=await fixture(t,{}),page=await browser.newPage(),errors=[];t.after(()=>page.close());page.on('pageerror',error=>errors.push(error.message));
 assert.equal(JSON.parse(await fs.readFile(f.configFile,'utf8')).general.autoplayLocalRenderer,undefined);assert.equal(JSON.parse(await fs.readFile(path.resolve(__dirname,'../../packaging/windows/spx-app.example.json'),'utf8')).general.autoplayLocalRenderer,undefined);
 await page.goto(f.origin+'/gc/Bench/Run');await page.locator('#loaderHolder').waitFor({state:'hidden'});assert.deepEqual(errors,[]);
});

test('the same bar on SPX pages as on Game Day at 1440 and 390 px, with its Stop; the name and the bare address open Game Day',{timeout:90000},async t=>{
 const f=await fixture(t),artifacts=path.resolve(__dirname,'../../build/browser-artifacts');await fs.mkdir(artifacts,{recursive:true});
 for(const width of [1440,390]){
  const context=await browser.newContext({viewport:{width,height:900}});t.after(()=>context.close());const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
  const bar=page.locator('header.pr-tabs'),pages=bar.getByRole('navigation',{name:'Pages'});
  for(const address of ['/game-day','/game-day/library','/game-day/health','/game-day/settings','/shows','/show/Bench','/gc/Bench/Run','/config','/about']){
   errors.length=0;await page.goto(f.origin+address);await page.waitForLoadState('load');assert.equal(await bar.count(),1,address);assert.equal(await bar.isVisible(),true,address);
   for(const name of ['Game Day','Library','Health','Settings'])assert.equal(await pages.getByRole('link',{name,exact:true}).isVisible(),true,address+' '+name);
   const tab={'/game-day':'Game Day','/game-day/library':'Library','/game-day/health':'Health'}[address]||'Settings';assert.equal(await pages.locator('[aria-current=page]').textContent(),tab,address);
   await page.locator('header.pr-tabs .pr-scheduler[data-state=reading]').waitFor({state:'detached'});assert.match(await bar.locator('.pr-ndi').textContent(),/^NDI output off$/,address);
   assert.equal(await bar.getByRole('button',{name:'Stop · black output',exact:true}).isEnabled(),true,address);
   assert.ok(await page.evaluate(()=>document.querySelector('header.pr-tabs').scrollWidth<=document.documentElement.clientWidth),address+' header overflows at '+width);
   if(address!=='/gc/Bench/Run')assert.deepEqual(errors,[],address);
  }
  // Stop on an SPX page reaches the same Stop as Game Day.
  await page.goto(f.origin+'/shows');await bar.getByRole('button',{name:'Stop · black output',exact:true}).click();
  await bar.getByText('Nothing is playing. Every output is already black.',{exact:true}).waitFor();
  await page.goto(f.origin+'/gc/Bench/Run');await evidenceShot(page,path.join(artifacts,'spx-one-header-rundown-'+width+'.png'));
  await bar.locator('.pr-brand').click();await page.waitForURL('**/game-day');errors.length=0;
  await page.waitForFunction(()=>document.querySelector('#game-select')!==null);await evidenceShot(page,path.join(artifacts,'spx-one-header-game-day-'+width+'.png'));
  await page.goto(f.origin+'/game-day/settings#about');await page.getByRole('link',{name:'Credits and licence',exact:true}).click();await page.waitForURL('**/about');assert.equal(await bar.isVisible(),true);
  await page.goto(f.origin+'/');await page.waitForURL('**/game-day');assert.deepEqual(errors,[]);
 }
});
