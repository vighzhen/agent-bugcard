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

test('conflicting nonzero completions keep the failure but do not invent an exit code', () => {
  const mirrors = [
    (id, code) => command('item.completed', id, 'failed', code),
    (id, code) => ({type:'event_msg', payload:{type:'item_completed', item:{
      type:'CommandExecution', id, status:'failed', exit_code:code
    }}})
  ];
  for (const mirror of mirrors) {
    for (const codes of [[126,127,126],[127,126,127]]) {
      const input = encode([thread('synthetic-main'), ...codes.map(code=>mirror('conflicting',code)),
        mirror('consistent',127), mirror('consistent',127)]);
      assert.deepEqual(parse(input).calls, [
        {n:1,kind:'Shell',state:'Error'},
        {n:2,kind:'Shell',state:'Error',exitCode:127}
      ]);
      const output = spawnSync(process.execPath,
        [path.join(__dirname,'../bin/agent-bugcard.cjs'),'--stdin','--exit-codes','--call','1'],
        {input,encoding:'utf8'});
      assert.equal(output.status,0,output.stderr);
      assert.match(output.stdout,/\*\*Call #1 · Shell · Error\*\*/);
      assert.doesNotMatch(output.stdout,/Next check|conflicting|synthetic-main|\*\*Call #1[^\n]*12[67]/);
    }
  }
});

test('duplicate textual completions do not invent a particular failure code', () => {
  const id='duplicate-shell-outcome';
  const call=(name)=>({type:'response_item',payload:{type:'function_call',call_id:id,name}});
  const wrap=(output)=>({type:'response_item',payload:{type:'function_call_output',call_id:id,output}});
  const header=(n)=>wrap('Chunk ID: synthetic\nWall time: 0.1 seconds\nProcess exited with code '+n+'\nOutput:\nSYNTHETIC_PRIVATE_OUTPUT');
  const legacy=(n)=>wrap(JSON.stringify({output:'SYNTHETIC_PRIVATE_OUTPUT',metadata:{duration_seconds:0.1,exit_code:n}}));
  for (const [name, output] of [['exec_command',header],['shell',legacy]]) {
    for (const pair of [[126,127],[127,126]]) {
      const input=encode([call(name),...pair.map(output)]);
      assert.deepEqual(parse(input).calls,[{n:1,kind:'Shell',state:'Error'}]);
      const o=spawnSync(process.execPath,[path.join(__dirname,'../bin/agent-bugcard.cjs'),
        '--stdin','--exit-codes','--format','text'],{input,encoding:'utf8'});
      assert.equal(o.status,0,o.stderr);
      assert.doesNotMatch(o.stdout+o.stderr,/126|127|duplicate-shell-outcome|SYNTHETIC_PRIVATE_OUTPUT/);
    }
    for (const pair of [[0,7],[7,0],[7,7]]) {
      assert.deepEqual(parse(encode([call(name),...pair.map(output)])).calls,
        [{n:1,kind:'Shell',state:'Error',exitCode:7}]);
    }
    const exact={type:'event_msg',payload:{type:'exec_command_end',call_id:id,exit_code:5}};
    assert.deepEqual(parse(encode([call(name),output(126),output(127),exact])).calls,
      [{n:1,kind:'Shell',state:'Error',exitCode:5}]);
  }
});

test('one multi-block response does not hide or invent a terminal shell outcome', () => {
  const id = 'SYNTHETIC_MULTI_BLOCK';
  const call = {type:'response_item',payload:{type:'function_call',call_id:id,name:'exec_command'}};
  const header = ending => 'Chunk ID: test\nWall time: 0.01 seconds\n'+ending+'\nOutput:\nSYNTHETIC_PRIVATE_OUTPUT';
  const blocks = values => values.map((value,i) => ({
    type:i%2 ? 'output_text' : 'text',
    text:header(value===null ? 'Process running with session ID 123' : 'Process exited with code '+value)
  }));
  const result = values => ({type:'response_item',payload:{
    type:'function_call_output',call_id:id,output:[{type:'text',text:'unstructured'},...blocks(values)]
  }});
  const terminal = {type:'event_msg',payload:{type:'exec_command_end',call_id:id,exit_code:57}};
  for (const codes of [[126,127],[127,126]]) {
    const input = encode([call,result(codes)]);
    assert.deepEqual(parse(input).calls,[{n:1,kind:'Shell',state:'Error'}]);
    const cli = spawnSync(process.execPath,[path.join(__dirname,'../bin/agent-bugcard.cjs'),
      '--stdin','--exit-codes','--call','1'],{input,encoding:'utf8'});
    assert.equal(cli.status,0,cli.stderr);
    assert.match(cli.stdout,/Call #1 · Shell · Error/);
    assert.doesNotMatch(cli.stdout+cli.stderr,/exit 12[67]|SYNTHETIC_/);
    assert.deepEqual(parse(encode([call,result(codes),terminal])).calls,
      [{n:1,kind:'Shell',state:'Error',exitCode:57}]);
  }
  assert.deepEqual(parse(encode([call,result([null,7]),result([8])])).calls,
    [{n:1,kind:'Shell',state:'Error'}]);
  for (const codes of [[0,7],[7,0],[7,7],[null,7],[7,null]]) {
    assert.deepEqual(parse(encode([call,result(codes)])).calls,
      [{n:1,kind:'Shell',state:'Error',exitCode:7}]);
  }
  assert.deepEqual(parse(encode([call,result([null,null])])).calls,
    [{n:1,kind:'Shell',state:'Unpaired'}]);
  assert.deepEqual(parse(encode([call,result([null,0])])).calls,
    [{n:1,kind:'Shell',state:'Returned'}]);
});

test('a shell call never guesses an exit code across modern and legacy result formats', () => {
  const id = 'SYNTHETIC_MIXED_FORMAT_ID';
  const payload = (type, rest) => ({type:'response_item',payload:{type,call_id:id,...rest}});
  const call = name => payload('function_call',{name});
  const modern = code => payload('function_call_output',{
    output:'Chunk ID: test\nWall time: 0.1 seconds\nProcess exited with code '+code+'\nSYNTHETIC_SECRET'
  });
  const legacy = code => payload('function_call_output',{
    output:JSON.stringify({output:'SYNTHETIC_SECRET',metadata:{duration_seconds:0.1,exit_code:code}})
  });
  const structured = {type:'event_msg',payload:{type:'exec_command_end',call_id:id,exit_code:5}};
  for (const name of ['shell','shell_command']) {
    for (const records of [[modern(126),legacy(127)],[legacy(126),modern(127)]]) {
      const input = encode([call(name),...records]);
      assert.deepEqual(parse(input).calls,[{n:1,kind:'Shell',state:'Error'}]);
      const out = spawnSync(process.execPath,[path.join(__dirname,'../bin/agent-bugcard.cjs'),
        '--stdin','--exit-codes'],{input,encoding:'utf8'});
      assert.equal(out.status,0,out.stderr);
      assert.doesNotMatch(out.stdout+out.stderr,/126|127|SYNTHETIC_|Next check/);
      assert.deepEqual(parse(encode([call(name),...records,structured])).calls,
        [{n:1,kind:'Shell',state:'Error',exitCode:5}]);
    }
    for (const [header, envelope] of [[0,7],[7,0],[7,7]]) {
      assert.deepEqual(parse(encode([call(name),modern(header),legacy(envelope)])).calls,
        [{n:1,kind:'Shell',state:'Error',exitCode:7}]);
    }
  }
  // Compatibility JSON is not authoritative for the modern exec_command tool.
  assert.deepEqual(parse(encode([call('exec_command'),modern(126),legacy(127)])).calls,
    [{n:1,kind:'Shell',state:'Error',exitCode:126}]);
});

test('declined commands do not export an exit code or a command-not-found hint', () => {
  const id='synthetic-declined-private-id';
  const payload=t=>({type:'event_msg',payload:{type:'item_completed',
    item:{id,type:'CommandExecution',status:t}}});
  const textMirror = {type:'response_item',payload:{type:'function_call_output',call_id:id,
    output:'Chunk ID: synthetic\nWall time: 0.01 seconds\nProcess exited with code 127\nOutput:\nSYNTHETIC_PRIVATE_STDOUT'}};
  const legacyEnd = {type:'event_msg',payload:{type:'exec_command_end',call_id:id,exit_code:127}};
  const inputCases=[
    [command('item.completed',id,'declined',127)],
    [payload('declined'),textMirror], [textMirror,payload('declined')],
    [payload('declined'),legacyEnd], [legacyEnd,payload('declined')],
  ];
  for(const events of inputCases) {
    const input=encode(events);
    const output=spawnSync(process.execPath,
      [path.join(__dirname,'../bin/agent-bugcard.cjs'),'--stdin','--call','1','--exit-codes'],
      {input,encoding:'utf8'});
    assert.equal(output.status,0,output.stderr);
    assert.match(output.stdout,/\*\*Call #1 · Shell · Error\*\*/);
    assert.doesNotMatch(output.stdout,/127|Next check|SYNTHETIC_PRIVATE|synthetic-declined/);
    assert.deepEqual(parse(input).calls,[{n:1,kind:'Shell',state:'Error'}]);
  }
  assert.deepEqual(parse(encode([command('item.completed',id,'failed',127)])).calls,
    [{n:1,kind:'Shell',state:'Error',exitCode:127}]);
});

test('explicit in-progress completions do not export a provisional exit code', () => {
  const legacy = (id,status,exit_code) => ({type:'event_msg',payload:{
    type:'item_completed',item:{type:'CommandExecution',id,status,exit_code,command:'fixture-command'}
  }});
  const input=encode([
    legacy('fixture-running', 'in_progress', 127),
    legacy('fixture-done', 'completed', 0),
    legacy('fixture-done', 'in_progress', 126),
    thread('fixture-thread'),
    command('item.completed','item_0','in_progress',127),
    command('item.completed','item_1','completed',0),
    command('item.completed','item_1','in_progress',126),
    command('item.completed','item_2','in_progress',127),
    command('item.completed','item_2','failed',42)
  ]);
  assert.deepEqual(parse(input).calls,[
    {n:1,kind:'Shell',state:'Unpaired'},
    {n:2,kind:'Shell',state:'Returned'},
    {n:3,kind:'Shell',state:'Unpaired'},
    {n:4,kind:'Shell',state:'Returned'},
    {n:5,kind:'Shell',state:'Error',exitCode:42}
  ]);
  const result=spawnSync(process.execPath,
    [path.join(__dirname,'../bin/agent-bugcard.cjs'),'--stdin','--exit-codes','--format','text'],
    {input,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/42/);
  assert.doesNotMatch(result.stdout+result.stderr,/12[67]|fixture-|SYNTHETIC_PRIVATE/);
});
