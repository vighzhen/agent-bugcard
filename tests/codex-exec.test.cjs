'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const {parse} = require('../src/core.cjs');

const thread = thread_id => ({type:'thread.started', thread_id});
const command = (type, id, status, exit_code) => ({type, item:{
  type:'command_execution', id, status, exit_code,
  command:'SYNTHETIC_PRIVATE_COMMAND', aggregated_output:'SYNTHETIC_PRIVATE_STDOUT'
}});
const encode = events => events.map(value => JSON.stringify(value)).join('\n')+'\n';

test('codex exec --json reads documented command lifecycle and preserves privacy', () => {
  const input=encode([
    thread('synthetic-first'),
    command('item.started','item_0','in_progress'),
    command('item.updated','item_0','in_progress',127),
    command('item.completed','item_0','completed',0),
    command('item.completed','item_1','failed',42),
    command('item.started','item_2','in_progress'),
    command('item.completed','item_2','in_progress'),
    command('item.completed','item_3','declined'),
    {type:'item.completed',item:{type:'agent_message',id:'item_4',text:'SYNTHETIC_PRIVATE_CHAT'}}
  ]);
  const parsed=parse(input);
  assert.equal(parsed.format,'Codex CLI');
  assert.deepEqual(parsed.calls,[
    {n:1,kind:'Shell',state:'Returned'},
    {n:2,kind:'Shell',state:'Error',exitCode:42},
    {n:3,kind:'Shell',state:'Unpaired'},
    {n:4,kind:'Shell',state:'Error'}
  ]);
  for(const format of ['md','text','svg']) {
    const output=spawnSync(process.execPath,
      [path.join(__dirname,'../bin/agent-bugcard.cjs'),'--stdin','--format',format,'--exit-codes'],
      {input,encoding:'utf8'});
    assert.equal(output.status,0,output.stderr);
    assert.match(output.stdout,/42/);
    assert.doesNotMatch(output.stdout + output.stderr,/SYNTHETIC_PRIVATE|synthetic-first|item_[0-9]|exit 127/);
  }
});

test('exec streams do not share item IDs with rollout or a second invocation', () => {
  const report=parse(encode([
    {type:'response_item',payload:{type:'function_call',name:'exec_command',call_id:'item_0'}},
    thread('reused-thread'),
    command('item.completed','item_0','failed',16),
    thread('reused-thread'),
    command('item.completed','item_0','completed',0),
    {type:'event_msg',payload:{type:'exec_command_end',call_id:'item_0',exit_code:4}}
  ]));
  assert.deepEqual(report.calls,[
    {n:1,kind:'Shell',state:'Error',exitCode:4},
    {n:2,kind:'Shell',state:'Error',exitCode:16},
    {n:3,kind:'Shell',state:'Returned'}
  ]);
  assert.equal(report.unmatched,0);
});
