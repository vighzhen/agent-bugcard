'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');
const {Blob} = require('node:buffer');
const {createHash} = require('node:crypto');
const {TextDecoder} = require('node:util');

const builtHtml = fs.readFileSync(path.join(__dirname,'../docs/index.html'),'utf8');

const htmlWithNormalNewlines = html => html.replace(/\r\n?/g, '\n');

function openBuiltPage(clipboard, browser, html = builtHtml) {
  // Match HTML parsing: CRLF in a Windows checkout becomes LF before textContent is read.
  html = htmlWithNormalNewlines(html);
  const script = html.match(/<script id="app-source">([\s\S]+?)<\/script>/)[1];
  const nodes = new Map();
  const makeNode = () => ({
    options: [], checked: true,
    classList: {toggle() {}},
    add(option) { this.options.push(option); },
    setAttribute() {},
    focus() {}, select() {},
    replaceChildren() { this.options.length = 0; },
    insertRow() { return {insertCell: makeNode}; }
  });
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, makeNode());
    return nodes.get(id);
  };
  node('cardLang').value = 'auto';
  node('app-source').textContent = script;
  node('offline-layout').textContent = html.match(
    /<script id="offline-layout" type="application\/json">([\s\S]+?)<\/script>/
  )[1];
  const ctx = vm.createContext({
    document: {
      documentElement: {}, getElementById: node, querySelector: makeNode,
      createElement: tag => browser.createElement(tag),
      querySelectorAll: () => []
    },
    navigator: {language:'en', clipboard}, location: {search:''},
    URL: browser?.url, Image: browser?.Image, Blob, setTimeout: () => {},
    URLSearchParams, TextDecoder, Option: function(label,value) { Object.assign(this,{label,value}); }
  });
  vm.runInContext(script, ctx);
  return {
    node,
    async select(blob) {
      const file = node('file');
      file.files = [blob];
      await file.onchange();
    }
  };
}
const trace = fs.readFileSync(path.join(__dirname,'../examples/claude.synthetic.jsonl'));
test('browser file input rejects invalid UTF-8 even if the trace would otherwise parse', async () => {
  const page = openBuiltPage();
  await page.select(new Blob([trace,'\n{"sentinel":"',Uint8Array.of(255),'"}']));
  assert.match(page.node('notice').textContent, /not valid UTF-8/);
  assert.equal(page.node('saveMd').disabled, true);
  assert.equal(page.node('md').value, '');
});
test('browser accepts UTF-8 BOM and still reports a separate malformed JSONL line', async () => {
  const page = openBuiltPage();
  await page.select(new Blob([Uint8Array.of(239,187,191),trace,'\n{broken']));
  assert.equal(page.node('saveMd').disabled, false);
  assert.match(page.node('legend').textContent, /1/);
  assert.ok(page.node('md').value);
});
test('browser enforces the file limit on the bytes actually returned before decoding', async () => {
  const page = openBuiltPage();
  const cap = 20 * 1024 * 1024;
  const bytes = new Uint8Array(cap + 1).fill(32);
  bytes.set(trace);
  // Invalid UTF-8 would win if the oversized buffer were decoded.
  bytes[cap] = 255;
  await page.select({size: trace.length, async arrayBuffer() { return bytes.buffer; }});
  assert.match(page.node('notice').textContent, /20 MiB/);
  assert.equal(page.node('saveMd').disabled,true);
  assert.equal(page.node('md').value,'');
  await page.select({size: cap, async arrayBuffer() { return bytes.buffer.slice(0,cap); }});
  assert.equal(page.node('notice').textContent,'');
  assert.equal(page.node('saveMd').disabled,false);
});

test('a read failure is not reported as a UTF-8 failure', async () => {
  const page = openBuiltPage();
  await page.select({size: 2, async arrayBuffer() { throw new Error('unreadable'); }});
  assert.equal(page.node('notice').textContent, 'Could not read the selected file.');
  assert.equal(page.node('saveMd').disabled, true);
});
test('an earlier invalid selection cannot overwrite a newer valid one', async () => {
  const page = openBuiltPage();
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const first = page.select({size: 1, arrayBuffer: () => pending});
  await page.select(new Blob([trace]));
  resolve(Uint8Array.of(255).buffer);
  await first;
  assert.equal(page.node('notice').textContent, '');
  assert.equal(page.node('saveMd').disabled, false);
});

test('后完成的旧复制请求不会覆盖最近请求的预览提示', async () => {
  const writes = [];
  const page = openBuiltPage({writeText(text) {
    return new Promise((resolve,reject) => writes.push({text,resolve,reject}));
  }});
  await page.select(new Blob([trace]));
  const first = page.node('copyText').onclick();
  const latest = page.node('copy').onclick();
  assert.equal(writes.length,2);
  assert.notEqual(writes[0].text,writes[1].text);
  writes[1].resolve();
  await latest;
  const feedback = page.node('feedback').textContent;
  const preview = page.node('md').value;
  assert.match(feedback,/^Copied\./);
  assert.equal(preview,writes[1].text);
  writes[0].reject(new Error('blocked'));
  await first;
  assert.equal(page.node('feedback').textContent,feedback);
  assert.equal(page.node('md').value,preview);
});

test('最近一次复制失败仍可选中相应纯文本', async () => {
  const writes = [];
  const page = openBuiltPage({writeText(text) {
    writes.push(text);
    return Promise.reject(new Error('blocked'));
  }});
  await page.select(new Blob([trace]));
  await page.node('copyText').onclick();
  assert.equal(page.node('exact').open,true);
  assert.equal(page.node('md').value,writes[0]);
  assert.match(page.node('feedback').textContent,/copy/i);
});

function openPngPage() {
  const images = [], encoders = [], saved = [];
  const page = openBuiltPage(undefined, {
    Image: class {
      constructor() {
        this.naturalWidth = 10;
        this.naturalHeight = 10;
        images.push(this);
      }
    },
    createElement(tag) {
      if (tag === 'canvas') {
        return {getContext: () => ({drawImage() {}}), toBlob: callback => encoders.push(callback)};
      }
      assert.equal(tag,'a');
      return {click() { saved.push([this.href,this.download]); }};
    },
    url: {createObjectURL: blob => blob.id}
  });
  return {images,encoders,saved,node:page.node};
}

test('PNG 编码完成前修改设置，即使改回也取消原下载', async () => {
  const {images,encoders,saved,node} = openPngPage();
  const download = node('savePng').onclick();
  images[0].onload();
  await Promise.resolve();
  node('nearby').checked = false;
  node('nearby').onchange();
  node('nearby').checked = true;
  node('nearby').onchange();
  assert.equal(encoders.length,1);
  encoders[0]({id:'obsolete-png'});
  await download;
  assert.deepEqual(saved,[]);
});

test('旧 PNG 失败不会在更新的下载完成后显示错误', async () => {
  const {images,encoders,saved,node} = openPngPage();
  const earlier = node('savePng').onclick();
  const latest = node('savePng').onclick();
  images[1].onload();
  await Promise.resolve();
  encoders[0]({id:'current-png'});
  await latest;
  images[0].onerror(new Error('old failure'));
  await earlier;
  assert.deepEqual(saved,[['current-png','agent-bugcard.png']]);
  assert.equal(node('feedback').textContent,'');
});

test('保存离线工具不会携带已打开的本地日志或收据', async () => {
  const blobs = [], downloads = [];
  const page = openBuiltPage(undefined, {
    createElement(tag) {
      assert.equal(tag, 'a');
      return {click() { downloads.push([this.href,this.download]); }};
    },
    url: {createObjectURL(blob) { blobs.push(blob); return 'blob:offline-fixture'; }}
  }, htmlWithNormalNewlines(builtHtml).replace(/\n/g, '\r\n'));
  const marker = 'unique-local-trace-fixture';
  const original = [
    {type:'function_call',name:'exec_command',arguments:JSON.stringify({cmd:marker}),call_id:marker},
    {type:'function_call_output',call_id:marker,output:'Chunk ID: ab1\nWall time: 0.01 seconds\nProcess exited with code 103\nOutput:\n' + marker}
  ].map(payload => JSON.stringify({type:'response_item',payload})).join('\n');
  await page.select(new Blob([original]));
  page.node('exitCodes').checked = true;
  page.node('exitCodes').onchange();
  assert.match(page.node('md').value, /103/);
  page.node('offline').onclick();
  assert.deepEqual(downloads,[['blob:offline-fixture','agent-bugcard.html']]);
  assert.equal(blobs.length,1);
  assert.equal(blobs[0].type,'text/html;charset=utf-8');
  const offline = await blobs[0].text();
  assert.equal(offline.includes(marker),false);
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  assert.equal(sha256(offline),sha256(htmlWithNormalNewlines(builtHtml)));
  const reopened = openBuiltPage(undefined,undefined,offline);
  assert.match(reopened.node('md').value, /127/);
  assert.equal(reopened.node('md').value.includes('103'),false);
});

for (const fails of [false,true]) {
  test('复制未完成时设置改回原值，不显示旧操作反馈：' + (fails ? '失败' : '成功'), async () => {
    const writes = [];
    const page = openBuiltPage({writeText(text) {
      return new Promise((resolve,reject) => writes.push({text,resolve,reject}));
    }});
    await page.select(new Blob([trace]));
    const previous = page.node('copyText').onclick();
    const nearby = page.node('nearby');
    nearby.checked = !nearby.checked;
    nearby.onchange();
    nearby.checked = !nearby.checked;
    nearby.onchange();
    const freshPreview = page.node('md').value;
    assert.notEqual(freshPreview,writes[0].text);
    if (fails) writes[0].reject(new Error('old failure'));
    else writes[0].resolve();
    await previous;
    assert.equal(page.node('feedback').textContent,'');
    assert.equal(page.node('md').value,freshPreview);
    assert.notEqual(page.node('exact').open,true);
  });
}


test('browser explains why input produced no receipt without exposing raw lines', async () => {
  const malformed = '{"LOCAL_FIXTURE_DETAIL":\n';
  const unmatched = JSON.stringify({type:'response_item',payload:{
    type:'function_call_output', call_id:'LOCAL_FIXTURE_DETAIL', output:'LOCAL_FIXTURE_DETAIL'
  }})+'\n';
  const page = openBuiltPage();
  for (const [input,reason] of [[malformed,/1 malformed lines skipped/],[unmatched,/1 unmatched result IDs/]]) {
    await page.select(new Blob([input]));
    const message = page.node('notice').textContent;
    assert.equal(page.node('saveMd').disabled,true);
    assert.equal(page.node('md').value,'');
    assert.match(message,reason);
    assert.doesNotMatch(message,/LOCAL_FIXTURE_DETAIL/);
  }
  await page.select(new Blob(['{}\n']));
  assert.doesNotMatch(page.node('notice').textContent,/malformed|unmatched/);
});


test('exact preview follows the most recent successful copy after a manual fallback', async () => {
  const writes = [];
  const page = openBuiltPage({writeText(text) {
    writes.push(text);
    if (writes.length === 1) return Promise.reject(new Error('blocked'));
    return Promise.resolve();
  }});
  await page.select(new Blob([trace]));
  await page.node('copyText').onclick();
  assert.equal(page.node('exact').open,true);
  assert.equal(page.node('md').value,writes[0]);
  await page.node('copy').onclick();
  assert.notEqual(writes[1],writes[0]);
  assert.equal(page.node('exact').open,true);
  assert.equal(page.node('md').value,writes[1]);
  assert.match(page.node('previewLabel').textContent,/Markdown/);
  await page.node('copyText').onclick();
  assert.equal(page.node('md').value,writes[2]);
  assert.match(page.node('previewLabel').textContent,/chat text/);
});


test('plain-text fallback stays selected while editing the same card', async () => {
  const page = openBuiltPage({writeText() { return Promise.reject(new Error('blocked')); }});
  await page.select(new Blob([trace]));
  await page.node('copyText').onclick();
  assert.equal(page.node('exact').open, true);
  assert.match(page.node('md').value, /^Agent Bugcard/);
  assert.match(page.node('md').value, /Shell/);
  const label = page.node('previewLabel').textContent;
  page.node('categories').checked = false;
  page.node('categories').onchange();
  assert.equal(page.node('previewLabel').textContent, label);
  assert.match(page.node('md').value, /^Agent Bugcard/);
  assert.doesNotMatch(page.node('md').value, /Shell/);
  await page.node('copy').onclick();
  assert.match(page.node('md').value, /^\*\*Agent Bugcard/);
  await page.node('copyText').onclick();
  page.node('codex').onclick();
  assert.match(page.node('md').value, /^\*\*Agent Bugcard/);
});

test('offline HTML exports failure without a disputed exit code, but keeps an exact code', async () => {
  const clipboard = [];
  const page = openBuiltPage({async writeText(value) { clipboard.push(value); }});
  const traceMarker = 'PRIVATE_SAMPLE_FOR_OFFLINE_TEST';
  const event = payload => JSON.stringify({type:'response_item',payload});
  const shell = id => event({type:'function_call',name:'exec_command',call_id:id,arguments:traceMarker});
  const output = (id, code) => event({
    type:'function_call_output',call_id:id,
    output:`Chunk ID: fixture\nWall time: 0.01 seconds\nProcess exited with code ${code}\nOutput:\n${traceMarker}`
  });
  await page.select(new Blob([[
    shell('disputed-id'), output('disputed-id',126), output('disputed-id',127),
    shell('confirmed-id'), output('confirmed-id',57), output('confirmed-id',57),
  ].join('\n')]));
  const codes = page.node('exitCodes');
  const focus = page.node('focus');
  assert.equal(codes.checked,false);
  assert.equal(codes.disabled,false);
  assert.doesNotMatch(page.node('md').value, /exit (57|126|127)/);
  for (const [call, code] of [['1',null], ['2',57]]) {
    focus.value = call;
    codes.checked = true;
    focus.onchange();
    await page.node('copy').onclick();
    await page.node('copyText').onclick();
    for (const body of clipboard.slice(-2)) {
      assert.match(body, new RegExp('Call #'+call+'[^\n]*Error'));
      assert.doesNotMatch(body,/disputed-id|confirmed-id|PRIVATE_SAMPLE_FOR_OFFLINE_TEST|\b12[67]\b/);
      if (code) assert.match(body, /Call #2[^\n]*Error \(exit 57\)/);
      else assert.doesNotMatch(body, /Call #1[^\n]*exit 57/);
    }
  }
  assert.equal(clipboard.length,4);
});

test('generated offline page does not export provisional exit codes', async () => {
  const clipboard = [];
  const page = openBuiltPage({async writeText(value) { clipboard.push(value); }});
  const command = (id,status,exit_code) => ({type:'item.completed',
    item:{id,type:'command_execution',command:'PRIVATE-FIXTURE',status,exit_code}});
  const legacy = (id,status,exit_code) => ({type:'event_msg',payload:{
    type:'item_completed',item:{id,type:'CommandExecution',command:'PRIVATE-FIXTURE',status,exit_code}
  }});
  const input = [
    legacy('legacy-running','in_progress',127),
    legacy('legacy-done','failed',42),
    legacy('legacy-done','in_progress',126),
    {type:'thread.started',thread_id:'private-thread-id'},
    command('item_0','in_progress',127),
    command('item_1','failed',57),
    command('item_1','in_progress',126),
  ].map(entry=>JSON.stringify(entry)).join('\n');
  await page.select(new Blob([input]));
  const focus = page.node('focus');
  for (const [call, state] of [
    ['1','Unpaired'],['2','Error (exit 42)'],['3','Unpaired'],['4','Error (exit 57)'],
  ]) {
    focus.value = call;
    page.node('exitCodes').checked = true;
    focus.onchange();
    await page.node('copy').onclick();
    await page.node('copyText').onclick();
    for (const body of clipboard.slice(-2)) {
      assert.ok(body.includes("| "+call+" | Shell | "+state+" |") || body.includes("#"+call+" · Shell · "+state), body);
      assert.doesNotMatch(body,/\b12[67]\b|PRIVATE-FIXTURE|legacy-running|private-thread-id/);
    }
  }
  assert.equal(clipboard.length,8);
});
