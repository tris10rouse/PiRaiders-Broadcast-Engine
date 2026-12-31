'use strict';
const {RossTalkBridge}=require('./rosstalk-bridge.cjs');
const {GRAPHIC_CODES}=require('./slideshow-controller.cjs');
const CODE=/^[A-Z][A-Z0-9_]{0,63}$/;
// Issue #311: the one RossTalk address of a game with several outputs. The socket, the allowed
// senders and the framing are the bridge's own, unchanged. A button is looked up in the table as
// it is now and handed to its output at once. That output's own bridge keeps the order and the limit
// and lets Stop go first: here nothing waits, and nothing is counted, for another output.
// A connection stays open however long the switcher is silent, and after a number that is not in the table.
class SwitcherListener extends RossTalkBridge {
  constructor(config,{table,press,heard=()=>{},allowEphemeral=false}){
    super(config,{handleCommand:async()=>{},prioritizeStop:true,heldConnections:true,allowEphemeral});
    Object.assign(this,{table,press,heard});
    this.on('result',value=>{if(value.code==='SOURCE_DENIED')this.tell({refused:true});});
  }
  tell(value){try{this.heard(Object.freeze({...value,at:Date.now()}));}catch{}}
  parse(line){
    const number=/^GPI ([0-9]{1,5})$/.exec(line);
    if(!number||number[0]!==line||Number(number[1])>65535)return{ok:false,code:'MALFORMED_COMMAND'};
    const gpi=Number(number[1]),row=this.table().find(value=>value.gpi===gpi);
    if(!row){this.tell({gpi,worked:false,listed:false});return{ok:false,code:'UNMAPPED_GPI'};}
    return{ok:true,command:{gpi,action:row.action,output:row.output,...(row.item===undefined?{}:{item:row.item})}};
  }
  admit(request){
    if(this.closed||this.faulted){this.rejectRequest(request,'CLOSED');return false;}
    this.accepted(request);
    let pressed;try{pressed=Promise.resolve(this.press({output:request.output,action:request.action,...(request.item===undefined?{}:{item:request.item})}));}catch{pressed=Promise.resolve(null);}
    void pressed.catch(()=>null).then(value=>{
      const ok=value?.ok===true;
      this.settlePriority(request,ok?'completed':'failed',ok?undefined:typeof value?.code==='string'&&CODE.test(value.code)?value.code:'HANDLER_FAILED');
      this.tell({gpi:request.gpi,worked:ok,listed:true,...(value?.code==='ITEM_NOT_IN_GAME'?{missing:true}:{}),...(value?.code==='OUTPUT_STARTING'||GRAPHIC_CODES.includes(value?.code)?{why:value.code}:{})});
    });
    return true;
  }
}
module.exports={SwitcherListener};
