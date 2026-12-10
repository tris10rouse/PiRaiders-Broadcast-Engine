'use strict';
// Q-096 review: a Ready snapshot is not verified in full again on every
// refresh; only when its folder, manifest or a media file changes. Counts the
// full verifications (the snapshot loader, wrapped before the service loads
// it). Synthetic identities and folders only.
const snapshot=require('../scripts/lib/exchange-snapshot.cjs');
const realLoad=snapshot.loadExchangeSnapshot;let loads=0;
snapshot.loadExchangeSnapshot=(...args)=>{loads++;return realLoad(...args);};
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {loadGameDayMachineConfig}=require('../scripts/lib/game-day-catalog.cjs');
const {createExchangeApprovalStore}=require('../scripts/lib/exchange-approval-store.cjs');
const {createExchangeSourceService}=require('../scripts/lib/exchange-source-service.cjs');
const {fixture,source,seal,copy,image}=require('./exchange-provider-fixtures.cjs');

const BEFORE=Date.parse('2026-10-20T12:00:00Z');
function timed(m){m.event.timing={timeZone:'America/Chicago',eventStartsAt:null,startSource:'missing',eventEndsAt:null,endSource:'missing',
  broadcastWindow:{startsAt:'2026-10-23T18:00:00-05:00',endsAt:'2026-10-23T23:45:00-05:00',startSource:'override',endSource:'override'},operatingWindow:null,unavailableReasons:[]};return seal(m);}
async function machineFor(f){
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),
    mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,runtimeRoot:path.join(f.parent,'runtime'),
    caspar:{executable:path.join(f.parent,'components','casparcg.exe'),cwd:path.join(f.parent,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,
      approvalDirectory:path.join(f.parent,'private','approvals'),approvalStoreId:crypto.randomUUID(),
      expectedCanonicalRoot:f.config.sourceRoot,binding:copy(f.config.binding)}};
  const file=path.join(f.parent,'machine-'+crypto.randomUUID()+'.json');await fs.writeFile(file,JSON.stringify(raw));
  const machine=await loadGameDayMachineConfig(file,{appRoot:f.parent,nodeExecutable:process.execPath});
  await fs.mkdir(path.dirname(machine.source.approvalDirectory),{recursive:true});
  assert.equal((await createExchangeApprovalStore().initialize(machine.source.approvalDirectory,machine.source.approvalStoreId)).ok,true);
  return machine;
}

test('a Ready snapshot is verified in full once, and again only when its files change',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f);
  const service=createExchangeSourceService(machine,{acceptance:{nowMs:()=>BEFORE,setTimeout:()=>({unref(){}}),clearTimeout:()=>{}}});
  t.after(()=>service.close());
  const pass=async()=>{assert.equal((await service.refreshCatalog()).ok,true);await service.whenLoaded();return service.loadingState().games[0].state;};
  assert.equal(await pass(),'ready');
  assert.equal(await pass(),'ready');
  loads=0;
  assert.equal(await pass(),'ready');
  assert.equal(await pass(),'ready');
  assert.equal(loads,0,'unchanged: no full verification');
  // Changed bytes: verified again, refused, loaded again.
  const [name]=(await fs.readdir(f.config.cacheDir)).filter(n=>/^[0-9a-f-]{36}$/.test(n));
  const media=path.join(f.config.cacheDir,name,'media'),[file]=await fs.readdir(media);
  await fs.writeFile(path.join(media,file),image('png',7));
  assert.equal(await pass(),'ready');
  assert.ok(loads>=1,'a changed folder is verified in full again');
  assert.equal((await fs.readdir(f.config.cacheDir)).filter(n=>/^[0-9a-f-]{36}$/.test(n)).length,2,'and loaded again');
});
