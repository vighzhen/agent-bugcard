#!/usr/bin/env node
'use strict';

const { readFileSync } = require('node:fs');

// Keep this contract independent of package.json's implicit npm inclusions.
const expected = new Set([
  'LICENSE', 'README.md', 'README.zh-CN.md', 'README.zh-Hant.md',
  'bin/agent-bugcard.cjs', 'examples/claude.synthetic.jsonl',
  'examples/codex.synthetic.jsonl', 'package.json', 'src/core.cjs', 'src/locale.cjs',
]);

try {
  const receipt = JSON.parse(readFileSync(0, 'utf8'));
  const entry = Array.isArray(receipt) && receipt.length === 1 && receipt[0];
  if (entry?.name !== 'agent-bugcard' || !Array.isArray(entry.files)) {
    throw new Error('invalid npm pack receipt');
  }
  const seen = new Set();
  for (const file of entry.files) {
    const path = file?.path;
    if (!expected.has(path) || seen.has(path)) throw new Error('unexpected or repeated package path');
    seen.add(path);
  }
  if (seen.size !== expected.size || entry.entryCount !== seen.size) {
    throw new Error('package path count mismatch');
  }
  process.stdout.write(`Verified ${seen.size} allowed package paths.\n`);
} catch {
  process.stderr.write('Package rejected: expected one npm pack receipt with exactly the allowed paths.\n');
  process.exitCode = 1;
}
