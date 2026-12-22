'use strict';
// The Game Day web adapter over real HTTP with the real views, for tests that send a page's own requests.
const path=require('node:path'),http=require('node:http');
const express=require('express'),session=require('express-session'),exphbs=require('express-handlebars');
const {createGameDayWeb}=require('../../scripts/lib/game-day-web.cjs');
const VIEWS=path.join(__dirname,'..','..','views');
async function serve(t,options,{username='',password='',store}={}){
  const prior=global.config;global.config={general:{username,password}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',VIEWS);
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port,origin='http://127.0.0.1:'+port;
  const {create=createGameDayWeb,...given}=options(port),web=create({port,...given});
  app.use(web.guard);app.use(session({secret:'synthetic-source-web',resave:false,saveUninitialized:false,...(store?{store}:{})}));app.use(web.router);
  let stopped=false;const stop=async()=>{if(stopped)return;stopped=true;await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;};
  t.after(stop);
  function request(url,{method='GET',headers={},json,from,raw}={}){return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:url,method,agent:false,...(from?{localAddress:from}:{}),
    headers:{Host:'127.0.0.1:'+port,...(json===undefined?{}:{'Content-Type':'application/json'}),...headers}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));
    res.on('end',()=>{const text=Buffer.concat(chunks).toString();let value;try{value=JSON.parse(text);}catch{}resolve({status:res.statusCode,headers:res.headers,text,value});});});
    req.setTimeout(30000,()=>req.destroy(Error('NO_ANSWER')));req.on('error',reject);req.end(raw!==undefined?raw:json===undefined?undefined:JSON.stringify(json));});}
  async function page(extra={}){const response=await request('/game-day',extra),match=/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(response.text);
    return{response,token:match?.[1],cookie:response.headers['set-cookie']?.[0].split(';')[0]};}
  return{web,request,origin,stop,page,
    post:(p,url,json,extra={})=>request(url,{method:'POST',json,headers:{Origin:origin,Cookie:p.cookie,'X-PiRaiders-CSRF':p.token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty',...extra}})};
}
module.exports={serve};
