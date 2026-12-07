#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {TextDecoder} = require('node:util');
const core = require('../src/core.cjs');
const languages = require('../src/locale.cjs');
const argv = process.argv.slice(2);
const delimiter = argv.indexOf('--');
const args = delimiter === -1 ? argv : argv.slice(0, delimiter);
const positionals = delimiter === -1 ? [] : argv.slice(delimiter + 1);
const localeIndex = args.indexOf('--lang');
const lang = localeIndex === -1 ? 'en' : languages.match(args[localeIndex + 1]);
function fail(message) { console.error(message); process.exit(2); }
if (!lang) fail('--lang: en | zh-Hans | zh-Hant');
const t = key => languages.text(lang,key);
const ioError = {
  en: {kind:'Choose a regular JSONL file, not a directory or other special file.', size:'Input exceeds 20 MiB.', encoding:'Input is not valid UTF-8. Save the JSONL file as UTF-8 and try again.', write:'Could not write output. Check the destination and try again.'},
  'zh-Hans': {kind:'请选择普通 JSONL 文件，而不是目录或其他特殊文件。', size:'输入超过 20 MiB。', encoding:'输入不是有效的 UTF-8。请将 JSONL 文件保存为 UTF-8 后重试。', write:'无法写入输出。请检查输出目标后重试。'},
  'zh-Hant': {kind:'請選擇一般 JSONL 檔案，而非資料夾或其他特殊檔案。', size:'輸入超過 20 MiB。', encoding:'輸入不是有效的 UTF-8。請將 JSONL 檔案儲存為 UTF-8 後重試。', write:'無法寫入輸出。請檢查輸出目標後重試。'}
}[lang];
// 输出设备写入失败时给出可操作提示，不打印原始错误与堆栈。
process.stdout.on('error',()=>fail(ioError.write));
const createError = {
  en: 'Could not create output file. Choose a new filename in an existing writable folder.',
  'zh-Hans': '无法新建输出文件。请选择已有可写文件夹内的新文件名。',
  'zh-Hant': '無法新增輸出檔案。請選擇既有可寫資料夾內的新檔名。'
}[lang];
const linkError = {
  en: 'This destination does not support hard links. Use a different folder or omit --output for UTF-8 stdout.',
  'zh-Hans': '此输出位置不支持硬链接。请选择其他文件夹，或去掉 --output 以输出 UTF-8 文本。',
  'zh-Hant': '此輸出位置不支援硬連結。請選擇其他資料夾，或省略 --output 以輸出 UTF-8 文字。'
}[lang];
const NOT_REGULAR = Symbol('not a regular file');
const usage = t('cliUsage') + ': node bin/agent-bugcard.cjs [--lang en|zh-Hans|zh-Hant] [--format md|svg|text] [--output PATH] [--summary-only] [--hide-categories] [--exit-codes] [--call NUMBER] ([--] FILE | --stdin)';

let file, format, output, nearby=true, categories=true, exitCodes=false, call, stdin=false, help=false;
for (let i=0; i<args.length; i++) {
  switch (args[i]) {
    case '--help':
    case '-h': help=true; break;
    case '--lang': if (i !== localeIndex) fail(usage); i++; break;
    case '--format': if (format !== undefined) fail(usage); format=args[++i]; if (!['md','svg','text'].includes(format)) fail(usage); break;
    case '--output':
      if (output !== undefined) fail(usage);
      output=args[++i];
      if (!output || output.startsWith('-')) fail(usage);
      break;
    case '--stdin': if (stdin) fail(usage); stdin=true; break;
    case '--summary-only': nearby=false; break;
    case '--hide-categories': categories=false; break;
    case '--exit-codes': exitCodes=true; break;
    case '--call': {
      if (call !== undefined) fail(usage);
      const value = args[++i];
      call=Number(value);
      if (!value || /[^0-9]/.test(value) || !Number.isSafeInteger(call) || call<1) fail(t('cliNumber'));
      break;
    }
    default:
      if (file || !args[i] || args[i].startsWith('-')) fail(usage);
      file=args[i];
  }
}
if (delimiter !== -1) {
  if (file || positionals.length !== 1 || !positionals[0]) fail(usage);
  [file] = positionals;
}
if (stdin && file) fail(usage);
if (call !== undefined && !nearby) {
  fail({
    en:'Use --call or --summary-only, not both.',
    'zh-Hans':'--call 与 --summary-only 不能同时使用。',
    'zh-Hant':'--call 與 --summary-only 不能同時使用。'
  }[lang]);
}

if (help) { process.stdout.write(usage+'\n'); return; }
if (!stdin && !file) fail(usage);

function renderReceipt(bytes) {
  let raw;
  try {
    // 保留开头的 BOM，由共用解析器处理；不以替换字符掩盖损坏的编码。
    raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  } catch { fail(ioError.encoding); }
  const receipt=core.parse(raw);
  const warning = receipt.invalid || receipt.unmatched ? core.notice(receipt,lang) : '';
  const failReceipt = key => fail([t(key), warning].filter(Boolean).join('\n'));
  if (!receipt.count) failReceipt('cliNone');
  if (call && !receipt.calls.some(row=>row.n===call && row.state==='Error')) failReceipt('cliCall');
  if (warning) console.error(warning);
  const render={md:core.markdown,svg:core.svg,text:core.plainText}[format ?? 'md'];
  const body=render(receipt,{lang,nearby,categories,exitCodes,call})+'\n';
  if (output === undefined) {
    process.stdout.write(body);
    return;
  }
  try {
    // 不覆盖已有文件；Windows 下不将备用数据流当成独立文件。
    if (process.platform === 'win32' && output.slice(path.win32.parse(output).root.length).includes(':')) {
      fail(createError);
    }
    writeNewFile(output,body);
  } catch (error) {
    if (error === OUTPUT_LINK_UNSUPPORTED) fail(linkError);
    fail(error === OUTPUT_WRITE_FAILED ? ioError.write : createError);
  }
}

const OUTPUT_WRITE_FAILED = Symbol('output write failed');
const OUTPUT_LINK_UNSUPPORTED = Symbol('output link unavailable');
function writeNewFile(destination, body) {
  // Stage on the destination filesystem. Linking a complete file publishes it
  // at once without replacing an existing name, even with competing writers.
  const parent=path.dirname(destination);
  // POSIX resolves each symlink before a following ..; path.join is lexical.
  const stageParent=process.platform === 'win32' ? parent : fs.realpathSync.native(parent);
  const staging=fs.mkdtempSync(path.join(stageParent,'.bugcard-'));
  const candidate=path.join(staging,'receipt');
  try {
    try {
      fs.writeFileSync(candidate,body,{encoding:'utf8',flag:'wx',mode:0o600});
    } catch {
      throw OUTPUT_WRITE_FAILED;
    }
    try {
      fs.linkSync(candidate,destination);
    } catch (error) {
      if (['ENOTSUP','EOPNOTSUPP','ENOSYS'].includes(error?.code)) throw OUTPUT_LINK_UNSUPPORTED;
      throw error;
    }
  } finally {
    // Never clean up the requested destination; another writer may own it.
    // Cleanup failure after publication does not invalidate the complete card.
    try { fs.unlinkSync(candidate); } catch {}
    try { fs.rmdirSync(staging); } catch {}
  }
}

async function readStdin() {
  const chunks=[];
  let size=0;
  for await (const chunk of process.stdin) {
    size+=chunk.length;
    if (size>core.limit) fail(ioError.size);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,size);
}

function readFileBounded(path) {
  // 某些平台不能以文件方式打开目录；仍须检查实际打开的描述符。
  if (!fs.statSync(path).isFile()) return NOT_REGULAR;
  const fd=fs.openSync(path,fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat=fs.fstatSync(fd);
    if (!stat.isFile()) return NOT_REGULAR;
    if (stat.size>core.limit) return null;
    const chunks=[];
    let size=0;
    // The opened file can grow after fstat; bound the bytes actually read.
    for (;;) {
      const chunk=Buffer.allocUnsafe(Math.min(64*1024,core.limit+1-size));
      const count=fs.readSync(fd,chunk,0,chunk.length,null);
      if (!count) return Buffer.concat(chunks,size);
      size+=count;
      if (size>core.limit) return null;
      chunks.push(chunk.subarray(0,count));
    }
  } finally {
    fs.closeSync(fd);
  }
}

if (stdin) {
  if (process.stdin.isTTY) fail(usage);
  readStdin().then(renderReceipt,()=>fail(t('cliRead')));
} else {
  let raw;
  try {
    raw=readFileBounded(file);
  } catch { fail(t('cliRead')); }
  if (raw===NOT_REGULAR) fail(ioError.kind);
  if (raw===null) fail(ioError.size);
  renderReceipt(raw);
}
