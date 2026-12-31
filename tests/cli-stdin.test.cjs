'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {spawnSync} = require('node:child_process');
const {test} = require('node:test');
const {limit} = require('../src/core.cjs');

const cli = join(__dirname,'../bin/agent-bugcard.cjs');
const example = join(__dirname,'../examples/claude.synthetic.jsonl');
const run = (args,input) => spawnSync(process.execPath,[cli,...args],{input,encoding:'utf8'});

test('CLI stdin uses the same parser and receipt options as file input', () => {
  const opts = ['--lang','zh-Hant','--format','text','--exit-codes'];
  const file = run([example,...opts]);
  const stdin = run(['--stdin',...opts],fs.readFileSync(example));
  assert.equal(file.status,0);
  assert.equal(stdin.status,0);
  assert.equal(stdin.stdout,file.stdout);
  assert.equal(stdin.stderr,file.stderr);
  assert.match(stdin.stdout,/結束碼 127/);
  assert.doesNotMatch(stdin.stdout,/sample-check/);
});

test('CLI stdin rejects conflicting sources and oversized or empty input', () => {
  const conflict = run(['--stdin',example]);
  assert.equal(conflict.status,2);
  assert.equal(conflict.stdout,'');
  const oversized = run(['--stdin'],Buffer.alloc(limit+1,32));
  assert.equal(oversized.status,2);
  assert.equal(oversized.stdout,'');
  assert.match(oversized.stderr,/20 MiB/);
  const empty = run(['--stdin'],'');
  assert.equal(empty.status,2);
  assert.equal(empty.stdout,'');
  assert.doesNotMatch(empty.stderr,/--format/);
});

test('CLI applies the byte cap even if the file size observed before reading is stale', (t) => {
  const {mkdtempSync, rmSync, writeFileSync} = fs;
  const folder = mkdtempSync(join(require('node:os').tmpdir(),'bugcard-size-'));
  t.after(() => rmSync(folder,{recursive:true,force:true}));
  const synthetic = join(folder,'synthetic.jsonl');
  const valid = fs.readFileSync(example);
  writeFileSync(synthetic,Buffer.concat([valid,Buffer.alloc(limit+1-valid.length,32)]));
  const cliSetup = `
    const fs = require('node:fs');
    const knownFile = {size: 1, isFile: () => true};
    const stat = fs.statSync, fstat = fs.fstatSync;
    const target = process.argv[3];
    fs.statSync = (name,...rest) => name===target ? knownFile : stat(name,...rest);
    fs.fstatSync = (fd,...rest) => {
      const observed = fstat(fd,...rest);
      return observed.size===${limit+1} ? knownFile : observed;
    };
    const cli = process.argv[2];
    process.argv = [process.execPath,cli,process.argv[3]];
    require(cli);
  `;
  const out = spawnSync(process.execPath,['-e',cliSetup,'--','fixture',cli,synthetic],{encoding:'utf8'});
  assert.equal(out.status,2,out.stderr);
  assert.equal(out.stdout,'');
  assert.match(out.stderr,/20 MiB/);
});

test('CLI file accepts exactly 20 MiB with an unchanged receipt', (t) => {
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(),'bugcard-size-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  const synthetic = join(folder,'synthetic.jsonl');
  const valid = fs.readFileSync(example);
  fs.writeFileSync(synthetic,Buffer.concat([valid,Buffer.alloc(limit-valid.length,32)]));
  const out = run([synthetic]);
  const original = run([example]);
  assert.equal(out.status,0,out.stderr);
  assert.equal(out.stdout,original.stdout);
  assert.equal(out.stderr,original.stderr);
});

test('CLI distinguishes a directory from oversized input in each language', (t) => {
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(),'bugcard-folder-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  for (const [lang,message] of [
    ['en','Choose a regular JSONL file, not a directory or other special file.'],
    ['zh-Hans','请选择普通 JSONL 文件，而不是目录或其他特殊文件。'],
    ['zh-Hant','請選擇一般 JSONL 檔案，而非資料夾或其他特殊檔案。']
  ]) {
    const out = run(['--lang',lang,folder]);
    assert.equal(out.status,2,out.stderr);
    assert.equal(out.stdout,'');
    assert.equal(out.stderr.trim(),message);
    assert.ok(!out.stderr.includes(folder));
  }
  const missing = run([join(folder,'not-here.jsonl')]);
  assert.equal(missing.status,2);
  assert.equal(missing.stdout,'');
  assert.equal(missing.stderr.trim(),'Could not read the selected file.');
});

test('CLI reports invalid UTF-8 without a partial receipt or original bytes', (t) => {
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(),'bugcard-encoding-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  const path = join(folder,'input.jsonl');
  const fixture = fs.readFileSync(example);
  const invalid = [
    Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(fixture.toString('utf8'),'utf16le')]),
    Buffer.concat([fixture,Buffer.from('\nTEST_ONLY_RAW_123'),Buffer.from([0xe4,0xb8])])
  ];
  for (const bytes of invalid) {
    fs.writeFileSync(path,bytes);
    for (const [lang,message] of [
      ['en','Input is not valid UTF-8. Save the JSONL file as UTF-8 and try again.'],
      ['zh-Hans','输入不是有效的 UTF-8。请将 JSONL 文件保存为 UTF-8 后重试。'],
      ['zh-Hant','輸入不是有效的 UTF-8。請將 JSONL 檔案儲存為 UTF-8 後重試。']
    ]) {
      for (const result of [run(['--lang',lang,path]),run(['--lang',lang,'--stdin'],bytes)]) {
        assert.equal(result.status,2,result.stderr);
        assert.equal(result.stdout,'');
        assert.equal(result.stderr.trim(),message);
      }
    }
  }
});

test('CLI accepts a UTF-8 BOM and retains JSONL partial-parse warnings', (t) => {
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(),'bugcard-encoding-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  const path = join(folder,'input.jsonl');
  const fixture = fs.readFileSync(example);
  const bytes = Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),fixture,Buffer.from('\n{虚构样例\n')]);
  fs.writeFileSync(path,bytes);
  for (const [args,input] of [[[path],undefined],[['--stdin'],bytes]]) {
    const result = run(args,input);
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stderr,/1 malformed lines skipped/);
    assert.match(result.stdout,/Partial input/);
    assert.doesNotMatch(result.stdout,/虚构样例/);
  }
});

test('CLI file accepts a path containing spaces and non-ASCII characters', (t) => {
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(),'bugcard-path-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  const path = join(folder,'本地 测试 日志.jsonl');
  const fixture = fs.readFileSync(example);
  fs.writeFileSync(path,fixture);
  const file = run([path,'--lang','zh-Hans']);
  const input = run(['--stdin','--lang','zh-Hans'],fixture);
  assert.equal(file.status,0,file.stderr);
  assert.equal(input.status,0,input.stderr);
  assert.equal(file.stdout,input.stdout);
  assert.equal(file.stderr,input.stderr);
  assert.doesNotMatch(file.stdout,/本地 测试 日志/);
});

test('CLI refuses repeated single-value options before generating any receipt', () => {
  const input = fs.readFileSync(example);
  for (const path of [[example], ['--stdin']]) {
    for (const options of [
      ['--call','3','--call','3'],
      ['--call','999','--call','3'],
      ['--format','md','--format','text'],
      ['--lang','zh-Hans','--lang','en'],
    ]) {
      const result = run([...path,...options],input);
      assert.equal(result.status,2,options.join(' '));
      assert.equal(result.stdout,'');
      assert.match(result.stderr,/--format/);
    }
  }
});


test('CLI reports failed receipt writes without exposing an internal stack', {
  skip: process.platform !== 'linux' || !fs.existsSync('/dev/full')
}, () => {
  const fd = fs.openSync('/dev/full','w');
  try {
    const bytes = fs.readFileSync(example);
    for (const [lang,message] of [
      ['en','Could not write output. Check the destination and try again.'],
      ['zh-Hans','无法写入输出。请检查输出目标后重试。'],
      ['zh-Hant','無法寫入輸出。請檢查輸出目標後重試。']
    ]) {
      for (const [source,input] of [[[example],undefined],[['--help'],undefined],[['--stdin'],bytes]]) {
        const result = spawnSync(process.execPath,[cli,'--lang',lang,...source],{
          input, encoding:'utf8', stdio:['pipe',fd,'pipe']
        });
        assert.ifError(result.error);
        assert.equal(result.status,2,result.stderr);
        assert.equal(result.stderr.trim(),message);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
});

test('显式调用编号与仅统计选项冲突时，不静默输出收据', () => {
  const input = fs.readFileSync(example);
  for (const [args, bytes, lang, message] of [
    [[example, '--call', '3', '--summary-only'], undefined, 'en', 'Use --call or --summary-only, not both.'],
    [['--summary-only', '--call', '3', '--stdin'], input, 'zh-Hans', '--call 与 --summary-only 不能同时使用。'],
    [['--summary-only', '--call', '3', '--', example], undefined, 'zh-Hant', '--call 與 --summary-only 不能同時使用。']
  ]) {
    const result = run(['--lang', lang, ...args], bytes);
    assert.ifError(result.error);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), message);
  }
  assert.equal(run([example, '--summary-only']).status, 0);
  assert.equal(run([example, '--call', '3']).status, 0);
});


test('CLI explains why input produced no receipt without exposing raw lines', () => {
  const malformed = '{"LOCAL_FIXTURE_DETAIL":\n';
  const unmatched = JSON.stringify({type:'response_item',payload:{
    type:'function_call_output', call_id:'LOCAL_FIXTURE_DETAIL', output:'LOCAL_FIXTURE_DETAIL'
  }})+'\n';
  for (const [input,reason] of [[malformed,/1 malformed lines skipped/],[unmatched,/1 unmatched result IDs/]]) {
    const result = run(['--stdin'],input);
    assert.equal(result.status,2,result.stderr);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,reason);
    assert.doesNotMatch(result.stderr,/LOCAL_FIXTURE_DETAIL/);
  }
  assert.doesNotMatch(run(['--stdin'],'{}\n').stderr,/malformed|unmatched/);
});

test('CLI help cannot hide invalid values or flags', () => {
  for (const args of [['--format','--help'], ['--call','-h'], ['--unknown','--help']]) {
    const result = run(args);
    assert.equal(result.status,2,args.join(' '));
    assert.equal(result.stdout,'');
    assert.ok(result.stderr);
  }
  for (const args of [['--help'], ['--lang','zh-Hans','-h']]) {
    const result = run(args);
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/--format/);
    assert.equal(result.stderr,'');
  }
});

test('CLI rejects empty file operands instead of silently switching input', () => {
  const input = fs.readFileSync(example);
  for (const [args, bytes] of [
    [['', example], undefined],
    [['', '--stdin'], input],
    [['--stdin', ''], input],
    [['--stdin', '--', ''], input],
    [['--', ''], undefined],
    [['', '--help'], undefined]
  ]) {
    const result = run(args, bytes);
    assert.ifError(result.error);
    assert.equal(result.status,2,JSON.stringify(args));
    assert.equal(result.stdout,'',JSON.stringify(args));
    assert.match(result.stderr,/--stdin/);
  }
  assert.equal(run(['--',example]).status,0);
  assert.equal(run(['--stdin'],input).status,0);
});

test('CLI does not infer failure from an unsafe legacy exit number', () => {
  const input = exit_code => [
    {type:'response_item',payload:{type:'function_call',name:'shell_command',call_id:'synthetic-cli-number'}},
    {type:'response_item',payload:{type:'function_call_output',call_id:'synthetic-cli-number',
      output:JSON.stringify({output:'SYNTHETIC_STDOUT',metadata:{duration_seconds:0.1,exit_code}})}}
  ].map(x=>JSON.stringify(x)).join('\n')+'\n';
  const opts = ['--stdin','--exit-codes'];
  const baseline = run(opts,input(0));
  assert.equal(baseline.status,0,baseline.stderr);
  for (const number of [9007199254740992,-9007199254740992,1e100]) {
    const result = run(opts,input(number));
    assert.equal(result.status,0,result.stderr);
    assert.equal(result.stdout,baseline.stdout);
    assert.equal(result.stderr,baseline.stderr);
  }
  const failed = run(opts,input(127));
  assert.equal(failed.status,0,failed.stderr);
  assert.match(failed.stdout,/127/);
  assert.doesNotMatch(failed.stdout,/SYNTHETIC_STDOUT|synthetic-cli-number/);
  const undisplayed = run(opts,input(256));
  assert.notEqual(undisplayed.stdout,baseline.stdout);
  assert.doesNotMatch(undisplayed.stdout,/256/);
});


test('CLI reports non-object JSONL records without exposing their content', () => {
  const fragments = 'null\n42\nfalse\n["private-fixture-array"]\n"private-fixture-string"\n';
  const unrelated = '{"type":"unsupported","data":"private-fixture-object"}\n';
  const baseline = run(['--stdin'], fs.readFileSync(example));
  const mixed = run(['--stdin'], fragments + unrelated + fs.readFileSync(example, 'utf8'));
  assert.equal(baseline.status, 0);
  assert.equal(baseline.stderr, '');
  assert.equal(mixed.status, 0);
  assert.match(mixed.stderr, /^5 malformed lines skipped\r?\n$/);
  assert.match(mixed.stdout, /5 malformed lines skipped/);
  assert.doesNotMatch(mixed.stdout + mixed.stderr, /private-fixture/);

  const only = run(['--stdin'], fragments + unrelated);
  assert.equal(only.status, 2);
  assert.equal(only.stdout, '');
  assert.match(only.stderr, /5 malformed lines skipped/);
  assert.doesNotMatch(only.stderr, /private-fixture/);
});

test('CLI keeps coverage diagnostics when the selected failure cannot be found', () => {
  const sample = fs.readFileSync(example, 'utf8');
  const orphan = JSON.stringify({type:'response_item',payload:{
    type:'function_call_output',call_id:'synthetic-private-orphan',output:'synthetic-private-body'
  }});
  const incomplete = sample + '\nnot-json-synthetic-private\n' + orphan + '\n';
  const opts = ['--stdin','--call','999'];
  const complete = run(opts, sample);
  const partial = run(opts, incomplete);
  for (const result of [complete,partial]) {
    assert.ifError(result.error);
    assert.equal(result.status,2);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/That call has no reported error/);
    assert.doesNotMatch(result.stderr,/synthetic-private/);
  }
  assert.doesNotMatch(complete.stderr,/malformed|unmatched/);
  assert.match(partial.stderr,/1 malformed lines skipped; 1 unmatched result IDs/);
  const selected = run(['--stdin','--call','3'],incomplete);
  assert.equal(selected.status,0,selected.stderr);
  assert.match(selected.stdout,/1 malformed lines skipped; 1 unmatched result IDs/);
  assert.doesNotMatch(selected.stdout + selected.stderr,/synthetic-private/);
});

test('CLI --output writes exact UTF-8 bytes without using stdout', t => {
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(),'bugcard-output-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  for (const format of ['svg','md','text']) {
    const out = join(folder,'诊断卡.'+format);
    const opts = ['--lang','zh-Hans','--format',format,'--exit-codes'];
    const expected = run([example,...opts]);
    assert.equal(expected.status,0,expected.stderr);
    const actual = run(['--stdin',...opts,'--output',out],fs.readFileSync(example));
    assert.equal(actual.status,0,actual.stderr);
    assert.equal(actual.stdout,'');
    assert.deepEqual(fs.readFileSync(out),Buffer.from(expected.stdout,'utf8'));
    assert.match(expected.stdout,/退出码 127/);
    if (process.platform !== 'win32') assert.equal(fs.statSync(out).mode & 0o077,0);
  }
});

test('CLI --output is exclusive and never copies input or filenames into errors', t => {
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(),'bugcard-exclusive-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  const existing = join(folder,'private-destination');
  fs.writeFileSync(existing,fs.readFileSync(example));
  const before = fs.readFileSync(existing);
  const collisions = [
    [example,'--output',existing], [existing,'--output',existing], [example,'--output',folder],
    [example,'--output',join(folder,'missing','private-destination')],
  ];
  for (const args of collisions) {
    const result = run(args);
    assert.equal(result.status,2,result.stderr);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/Could not create output file/);
    assert.doesNotMatch(result.stderr,/private-destination|sample-check/);
    assert.deepEqual(fs.readFileSync(existing),before);
  }
  const absent = join(folder,'should-not-exist');
  assert.equal(run(['--stdin','--output',absent],'invalid input').status,2);
  assert.equal(run([example,'--output',absent,'--output',existing]).status,2);
  assert.equal(run([example,'--output','--help']).status,2);
  assert.equal(fs.existsSync(absent),false);
});

test('competing real CLI exports publish exactly one complete receipt', async t => {
  const {spawn} = require('node:child_process');
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(),'bugcard-contention-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  const destination = join(folder,'private-collision.svg');
  const options = ['en','zh-Hans'].map(lang => ['--lang',lang,'--format','svg']);
  const expected = options.map(opts => {
    const expectedResult = run([example,...opts]);
    assert.equal(expectedResult.status,0,expectedResult.stderr);
    return expectedResult.stdout;
  });
  assert.notEqual(expected[0],expected[1]);
  const actual = await Promise.all(options.map(opts => new Promise((resolve,reject) => {
    const child = spawn(process.execPath,[
      join(__dirname,'../bin/agent-bugcard.cjs'), example, ...opts, '--output', destination
    ],{stdio:['ignore','pipe','pipe']});
    let stdout='', stderr='';
    child.stdout.setEncoding('utf8').on('data',data => { stdout+=data; });
    child.stderr.setEncoding('utf8').on('data',data => { stderr+=data; });
    child.on('error',reject);
    child.on('close',(status,signal) => resolve({status,signal,stdout,stderr}));
  })));
  assert.deepEqual(actual.map(x=>x.status).sort(),[0,2]);
  for (const result of actual) {
    assert.equal(result.signal,null);
    assert.equal(result.stdout,'');
    assert.doesNotMatch(result.stderr,/private-collision/);
  }
  const winner=actual.findIndex(x=>x.status===0);
  assert.deepEqual(fs.readFileSync(destination),Buffer.from(expected[winner],'utf8'));
  assert.deepEqual(fs.readdirSync(folder),['private-collision.svg']);
});

test('CLI retries the same name after an OS-limited write without leaving a partial export', {
  skip: process.platform !== 'linux' || !fs.existsSync('/bin/bash'),
}, t => {
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(),'bugcard-short-write-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  const dest = join(folder,'可重试.svg');
  const opts = [example,'--lang','zh-Hans','--format','svg','--exit-codes'];
  const normal = run(opts);
  assert.equal(normal.status,0,normal.stderr);
  // On Linux Bash an output block is at most 1024 bytes. The kernel, not a
  // stubbed fs, stops this write after it has made partial progress.
  assert.ok(Buffer.byteLength(normal.stdout) > 1024);
  const limited = spawnSync('/bin/bash',[
    '-c','trap "" XFSZ; ulimit -f 1 || exit 125; exec "$@"','bugcard-test',
    process.execPath,cli,...opts,'--output',dest,
  ], {encoding:'utf8',timeout:5000});
  assert.ifError(limited.error);
  assert.equal(limited.status,2);
  assert.equal(limited.stdout,'');
  assert.match(limited.stderr,/无法写入输出/);
  assert.deepEqual(fs.readdirSync(folder),[]);
  const recovered = run([...opts,'--output',dest]);
  assert.equal(recovered.status,0,recovered.stderr);
  assert.deepEqual(fs.readFileSync(dest),Buffer.from(normal.stdout,'utf8'));
  assert.deepEqual(fs.readdirSync(folder),['可重试.svg']);
});

test('CLI explains unsupported hard links and leaves the destination clean', t => {
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(),'bugcard-no-links-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  const out = join(folder,'private-destination.svg');
  const preload = join(folder,'simulate-link.cjs');
  fs.writeFileSync(preload,`
    const fs = require('node:fs');
    fs.linkSync = (candidate) => {
      if (fs.statSync(candidate).size === 0) throw new Error('empty fixture');
      throw Object.assign(new Error('private filesystem detail'),{code:process.env.TEST_LINK_ERROR});
    };
  `);
  for (const [lang,code,hint] of [
    ['en','ENOTSUP',/hard links.*omit --output/i],
    ['zh-Hans','EOPNOTSUPP',/硬链接.*去掉 --output/],
    ['zh-Hant','ENOSYS',/硬連結.*省略 --output/],
    ['en','EACCES',/Choose a new filename/],
  ]) {
    const opts = [example,'--lang',lang,'--format','svg'];
    const env = {...process.env, TEST_LINK_ERROR:code};
    const failed = spawnSync(process.execPath,['--require',preload,cli,...opts,'--output',out],{
      env, encoding:'utf8',
    });
    assert.equal(failed.status,2,failed.stderr);
    assert.equal(failed.stdout,'');
    assert.match(failed.stderr,hint);
    assert.doesNotMatch(failed.stderr,/private filesystem detail|private-destination/);
    assert.deepEqual(fs.readdirSync(folder),['simulate-link.cjs']);
    const fallback = spawnSync(process.execPath,['--require',preload,cli,...opts],{env,encoding:'utf8'});
    assert.equal(fallback.status,0,fallback.stderr);
    assert.equal(fallback.stdout,run(opts).stdout);
  }
});

test('POSIX output follows a symlink before resolving the parent component', {
  skip: process.platform === 'win32',
}, t => {
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(),'bugcard-output-alias-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  const real = join(folder,'real');
  fs.mkdirSync(join(real,'nested'),{recursive:true});
  fs.mkdirSync(join(real,'reports'));
  fs.symlinkSync(join(real,'nested'),join(folder,'alias'),'dir');
  // Pass the spelling unchanged; POSIX resolves alias before the .. component.
  const spelled = folder+'/alias/../reports/result.svg';
  const dest = join(real,'reports','result.svg');
  const opts = [example,'--format','svg'];
  const expected = run(opts);
  assert.equal(expected.status,0,expected.stderr);
  const exported = run([...opts,'--output',spelled]);
  assert.equal(exported.status,0,exported.stderr);
  assert.deepEqual(fs.readFileSync(dest),Buffer.from(expected.stdout,'utf8'));
  assert.equal(run([...opts,'--output',spelled]).status,2);
  assert.deepEqual(fs.readFileSync(dest),Buffer.from(expected.stdout,'utf8'));
  assert.deepEqual(fs.readdirSync(join(real,'reports')),['result.svg']);
  assert.deepEqual(fs.readdirSync(folder).sort(),['alias','real']);
});
