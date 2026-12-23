'use strict';
// The weather delay notice: its words, the address and crop of the weather page, and what an output shows of them.
// ADR: docs/adr/weather-delay.md
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createWeatherPage,cropOf,addressOf}=require('./weather-page.cjs');
const HOME='https://app.perryweather.com/';
const WORDS=Object.freeze({title:'LIGHTNING DELAY',message:'Please follow the directions of event staff.'});
const COVERED='Delay in effect. Wait for the announcement.';
function failure(code){return Object.assign(Error(code),{code});}
function text(value,max){return typeof value==='string'&&value.trim().length>0&&value.length<=max&&!/[\x00-\x09\x0b-\x1f\x7f]/.test(value)?value.trim():null;}
function wordsOf(value){const title=text(value?.title,40),message=text(value?.message,200);return title&&message&&!title.includes('\n')&&message.split('\n').length<=4?Object.freeze({title,message}):null;}
function createWeatherDelay({folder,...options}){
  const file=path.join(folder,'weather-delay.json');let kept={address:null,crop:null,...WORDS},read=null,writing=Promise.resolve();
  // A file that can't be read or is not well formed gives the standard words and no crop: the notice still works.
  const load=()=>read||=fs.readFile(file,'utf8').then(raw=>{
    const value=JSON.parse(raw);kept={address:addressOf(value.address),crop:cropOf(value.crop),...(wordsOf(value)||WORDS)};
  }).catch(()=>{});
  function keep(changes){
    const job=writing.then(async()=>{
      await load();const next={...kept,...changes},temporary=file+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';
      try{const handle=await fs.open(temporary,'wx');try{await handle.writeFile(JSON.stringify(next)+'\n');await handle.sync();}finally{await handle.close();}await fs.rename(temporary,file);}
      catch{await fs.rm(temporary,{force:true}).catch(()=>{});throw failure('WEATHER_NOT_SAVED');}
      kept=next;
    });
    writing=job.catch(()=>{});return job;
  }
  const page=createWeatherPage({profile:path.join(folder,'weather-browser'),home:HOME,...options,saved:()=>kept,keep});
  void load();
  async function setWords(value){const words=wordsOf(value);if(!words)throw failure('INVALID_REQUEST');await keep(words);}
  /** What an output shows now. `picture` is null whenever the page can't be believed: the output then says so in words. */
  function notice(){const now=page.current();return Object.freeze({title:kept.title,message:kept.message,covered:COVERED,picture:now?.id??null,bytes:now?.bytes??null});}
  return Object.freeze({show:async()=>{await load();return page.show();},use:page.use,state:()=>Object.freeze({...page.state(),title:kept.title,message:kept.message}),picture:page.picture,agree:page.agree,forget:page.forget,
    whole:page.whole,setCrop:async value=>{await load();return page.setCrop(value);},setWords,notice,ready:load,close:page.close});
}
module.exports={createWeatherDelay,COVERED,WORDS};
