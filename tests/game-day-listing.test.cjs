'use strict';
// Q-099 (Q-085 part 1): the Game Day listing rules, pure.
const test=require('node:test'),assert=require('node:assert/strict');
const {servesEvent,selectionWaiting,liveSelectionCount,removedOnly,listedOnGameDay,GAME_DAY_WAITING_CODES}=require('../scripts/lib/game-day-listing.cjs');
const sel=manifestState=>({manifestState});

test('listed unless every one of at least one entry is removed',()=>{
  const event={eventKey:'E'};
  assert.equal(listedOnGameDay(event,[]),true,'no entries: listed (No media assigned)');
  assert.equal(listedOnGameDay(event,[sel('removed')]),false);
  assert.equal(listedOnGameDay(event,[sel('removed'),sel('removed')]),false);
  assert.equal(listedOnGameDay(event,[sel('removed'),sel('empty')]),true);
  assert.equal(listedOnGameDay(event,[sel('incomplete')]),true);
  assert.equal(removedOnly([]),false);assert.equal(removedOnly([sel('removed')]),true);
  assert.equal(liveSelectionCount([sel('removed'),sel('complete'),sel('empty')]),2);
});

test('without a version 2 scope this machine serves every event the catalog sends; never by venue or sport (Q-109 in game-day-own-systems)',()=>{
  for(const venue of ['Synthetic Gym','Synthetic Stadium',''])for(const eventType of ['Basketball','Football'])
    assert.equal(servesEvent({eventKey:'E',venue,eventType,playbackArea:'Arena Playback'}),true);
  assert.equal(servesEvent(null),false);assert.equal(listedOnGameDay(null,[]),false);
});

test('only complete media is loadable; everything else waits for the Scheduler',()=>{
  assert.equal(selectionWaiting(sel('complete')),null);
  assert.equal(selectionWaiting(sel('incomplete')),'MEDIA_INCOMPLETE');
  assert.equal(selectionWaiting(sel('empty')),'MEDIA_EMPTY');
  assert.equal(selectionWaiting(sel('removed')),'MEDIA_REMOVED');
  assert.equal(selectionWaiting(sel('toString')),'MEDIA_INCOMPLETE');assert.equal(selectionWaiting(null),'MEDIA_INCOMPLETE');
  assert.ok(Object.isFrozen(GAME_DAY_WAITING_CODES));
  for(const code of Object.values(GAME_DAY_WAITING_CODES))assert.match(code,/^[A-Z][A-Z0-9_]+$/);
});
