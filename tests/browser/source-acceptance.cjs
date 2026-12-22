'use strict';
// Q-126: the real end-to-end Game Day tests accept through the acceptance pass
// (Q-095), never through the review and approve routes. A synthetic game with
// times from the Scheduler, and the pass's clock and timers for the trusted
// web-adapter seam (createGameDayWeb's sourceAcceptance): a fixed time three
// days before the game, and no timer ever fires, so only the page's own
// refreshes run a pass. Every name and time is synthetic.
const GAME_START='2026-10-23T18:00:00-05:00',GAME_END='2026-10-23T23:45:00-05:00',BEFORE_GAME=Date.parse('2026-10-20T12:00:00Z');
function timedSource(){
  const {source,seal}=require('../exchange-provider-fixtures.cjs');const m=source();
  m.event.timing={timeZone:'America/Chicago',eventStartsAt:null,startSource:'missing',eventEndsAt:null,endSource:'missing',
    broadcastWindow:{startsAt:GAME_START,endsAt:GAME_END,startSource:'override',endSource:'override'},operatingWindow:null,unavailableReasons:[]};
  return seal(m);
}
const beforeGame=()=>({nowMs:()=>BEFORE_GAME,setTimeout:()=>({unref(){}}),clearTimeout:()=>{}});
// These tests set only the acceptance clock back to before the game. The outputs' own
// turning on and off (Q-166) reads the PC's clock, so it would end the finished game
// in the middle of a test: it is left out here and has its own tests.
const stillOutputs=()=>({check:async()=>'WAITING',state:()=>({mode:'automatic',code:'WAITING'}),close(){}});
module.exports={stillOutputs,timedSource,beforeGame,BEFORE_GAME};
