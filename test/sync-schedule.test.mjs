import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scheduleDue} from '../extension/sync-schedule.js';
const stamp=(d,h,m)=>+new Date(2026,11,d,h,m);
test('off by default and malformed frequencies cannot trigger sync',()=>{
  const now=Date.now();
  for(const plan of [undefined,{mode:'off',start:now},{mode:'daily',time:'24:00',start:now},...[0,0.5,-1,8761].map(hours=>({mode:'hours',hours,start:now}))])
    assert.equal(scheduleDue(plan,0,now),null);
});
test('interval begins on save, manual checks restart it',()=>{
  const plan={mode:'hours',hours:3,start:stamp(23,21,30)};
  assert.equal(scheduleDue(plan,stamp(23,18,0),stamp(23,22,0)),stamp(24,0,30));
  assert.equal(scheduleDue(plan,stamp(23,22,0),stamp(23,22,5)),stamp(24,1,0));
});
test('daily local time, midnight, missed days and manual checks',()=>{
  const plan={mode:'daily',time:'00:00',start:stamp(23,23,58)};
  assert.equal(scheduleDue(plan,stamp(23,23,59),stamp(24,0,0)),stamp(24,0,0));
  assert.equal(scheduleDue(plan,0,stamp(27,12,30)),stamp(24,0,0));
  assert.equal(scheduleDue(plan,stamp(27,12,30),stamp(27,12,30)),stamp(28,0,0));
});
