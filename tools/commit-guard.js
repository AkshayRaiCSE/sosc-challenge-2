'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');

const LARGE_FILE_BYTES = 1024 * 1024; // 1 MB
const MAX_STAGED_SHOWN = 40;
const MAX_GROUP_SHOWN = 6;
// Long lines (for example minified files or binary data) are scanned in
// windows. The overlap keeps a secret that crosses a window boundary visible.
const SCAN_WINDOW_CHARS = 64 * 1024;
const SCAN_OVERLAP_CHARS = 4096;

const GROUPS = [
  { name: 'Sensitive files', level: 'stop' },
  { name: 'Secrets in file contents', level: 'stop' },
  { name: 'Unnecessary or generated files', level: 'check' },
  { name: 'Large files', level: 'check' },
  { name: 'Possible hard-coded secrets', level: 'check' },
];

const STATUS_LABELS = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  T: 'type change',
  U: 'unmerged',
  X: 'unknown',
  B: 'broken',
  R: 'renamed',
  C: 'copied',
};

// ---------------------------------------------------------------------------
// Filename checks
// ---------------------------------------------------------------------------

const ENV_TEMPLATE_SUFFIXES = new Set(['example', 'sample', 'template', 'dist']);

const SENSITIVE_EXTENSIONS = new Set([
  '.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.ppk', '.kdbx', '.secret',
]);

const SENSITIVE_BASENAMES = new Map([
  ['.envrc', 'direnv file may contain secrets'],
  ['.npmrc', 'npm config file may contain access tokens'],
  ['.pypirc', 'PyPI config file may contain access tokens'],
  ['.netrc', 'netrc file may contain passwords'],
  ['_netrc', 'netrc file may contain passwords'],
  ['.git-credentials', 'Git credentials file'],
  ['credentials.json', 'credentials file may contain secrets'],
  ['credentials.yml', 'credentials file may contain secrets'],
  ['credentials.yaml', 'credentials file may contain secrets'],
  ['secrets.json', 'secrets file may contain secrets'],
  ['secrets.yml', 'secrets file may contain secrets'],
  ['secrets.yaml', 'secrets file may contain secrets'],
]);

const JUNK_DIRS = new Map([
  ['node_modules', 'dependency folder'],
  ['bower_components', 'dependency folder'],
  ['dist', 'build output folder'],
  ['build', 'build output folder'],
  ['out', 'build output folder'],
  ['coverage', 'test coverage output'],
  ['.next', 'generated output folder'],
  ['.nuxt', 'generated output folder'],
  ['.output', 'generated output folder'],
  ['.svelte-kit', 'generated output folder'],
  ['.cache', 'cache folder'],
  ['.parcel-cache', 'cache folder'],
  ['.pytest_cache', 'cache folder'],
  ['.mypy_cache', 'cache folder'],
  ['.ruff_cache', 'cache folder'],
  ['__pycache__', 'Python cache folder'],
  ['.tox', 'generated environment folder'],
  ['.venv', 'virtual environment folder'],
  ['venv', 'virtual environment folder'],
  ['target', 'build output folder'],
]);

const JUNK_BASENAMES = new Map([
  ['.ds_store', 'macOS metadata file'],
  ['thumbs.db', 'Windows thumbnail cache file'],
  ['ehthumbs.db', 'Windows thumbnail cache file'],
  ['desktop.ini', 'Windows folder settings file'],
]);

const JUNK_EXTENSIONS = new Map([
  ['.log', 'log file'],
  ['.tmp', 'temporary file'],
  ['.temp', 'temporary file'],
  ['.bak', 'backup file'],
  ['.orig', 'backup file'],
  ['.swp', 'editor swap file'],
  ['.swo', 'editor swap file'],
  ['.tsbuildinfo', 'build cache file'],
  ['.pyc', 'compiled Python file'],
  ['.pyo', 'compiled Python file'],
]);

function normalizePath(filePath) {
  return filePath.replace(/\\/g, '/');
}

function isEnvironmentFilename(base) {
  const match = /(?:^|\.)env(?:\.|$)/.exec(base);
  if (!match) return false;

  const afterEnv = base.slice(match.index + match[0].length);
  return !(match[0].endsWith('.') && ENV_TEMPLATE_SUFFIXES.has(afterEnv));
}

function classifyFilename(filePath) {
  const normalized = normalizePath(filePath);
  const lower = normalized.toLowerCase();
  const parts = lower.split('/');
  const base = parts[parts.length - 1];

  if (isEnvironmentFilename(base)) {
    return [{
      level: 'stop',
      group: 'Sensitive files',
      file: filePath,
      message: 'environment file may contain secrets',
    }];
  }

  if (SENSITIVE_BASENAMES.has(base)) {
    return [{
      level: 'stop',
      group: 'Sensitive files',
      file: filePath,
      message: SENSITIVE_BASENAMES.get(base),
    }];
  }

  const dot = base.lastIndexOf('.');
  const extension = dot > 0 ? base.slice(dot) : '';
  if (SENSITIVE_EXTENSIONS.has(extension)) {
    return [{
      level: 'stop',
      group: 'Sensitive files',
      file: filePath,
      message: 'private key, certificate store, or secret file',
    }];
  }

  if (/^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?(?:$|[._-])/.test(base) && !base.endsWith('.pub')) {
    return [{
      level: 'stop',
      group: 'Sensitive files',
      file: filePath,
      message: 'SSH private key file',
    }];
  }

  if (/^service[-_]?account[^/]*\.(?:json|ya?ml)$/.test(base)) {
    return [{
      level: 'stop',
      group: 'Sensitive files',
      file: filePath,
      message: 'service account key file may contain a private key',
    }];
  }

  if (/^client[_-]?secret[^/]*\.json$/.test(base)) {
    return [{
      level: 'stop',
      group: 'Sensitive files',
      file: filePath,
      message: 'client secret file may contain credentials',
    }];
  }

  for (let i = 0; i < parts.length - 1; i++) {
    const reason = JUNK_DIRS.get(parts[i]);
    if (reason) {
      return [{
        level: 'check',
        group: 'Unnecessary or generated files',
        file: filePath,
        message: `inside ${parts[i]}/ (${reason})`,
      }];
    }
  }

  if (JUNK_BASENAMES.has(base)) {
    return [{
      level: 'check',
      group: 'Unnecessary or generated files',
      file: filePath,
      message: JUNK_BASENAMES.get(base),
    }];
  }

  if (JUNK_EXTENSIONS.has(extension)) {
    return [{
      level: 'check',
      group: 'Unnecessary or generated files',
      file: filePath,
      message: JUNK_EXTENSIONS.get(extension),
    }];
  }

  if (base.endsWith('~')) {
    return [{
      level: 'check',
      group: 'Unnecessary or generated files',
      file: filePath,
      message: 'backup file',
    }];
  }

  return [];
}

// ---------------------------------------------------------------------------
// Content checks
// ---------------------------------------------------------------------------

// These formats are distinctive enough to be treated as a definite secret.
// Labels are shown to the user; matched values are deliberately never printed.
const STOP_CONTENT_RULES = [
  {
    id: 'private-key',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/,
    message: 'looks like a private key block',
  },
  {
    id: 'github-token',
    regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
    message: 'looks like a GitHub token',
  },
  {
    id: 'github-fine-grained-token',
    regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
    message: 'looks like a GitHub token',
  },
  {
    id: 'aws-access-key',
    regex: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/,
    message: 'looks like an AWS access key ID',
  },
  {
    id: 'slack-token',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
    message: 'looks like a Slack token',
  },
  {
    id: 'stripe-live-key',
    regex: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/,
    message: 'looks like a Stripe live secret key',
  },
  {
    id: 'google-api-key',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/,
    message: 'looks like a Google API key',
  },
  {
    id: 'npm-token',
    regex: /\bnpm_[A-Za-z0-9]{36,}\b/,
    message: 'looks like an npm access token',
  },
  {
    id: 'gitlab-token',
    regex: /\bglpat-[A-Za-z0-9_-]{20,}\b/,
    message: 'looks like a GitLab access token',
  },
  {
    id: 'anthropic-key',
    regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
    message: 'looks like an Anthropic API key',
  },
  {
    id: 'openai-key',
    regex: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/,
    message: 'looks like an OpenAI-style API key',
  },
  {
    id: 'sendgrid-key',
    regex: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/,
    message: 'looks like a SendGrid API key',
  },
  {
    id: 'pypi-token',
    regex: /\bpypi-[A-Za-z0-9_-]{20,}\b/,
    message: 'looks like a PyPI token',
  },
];

// Assignments such as PASSWORD=..., apiKey: "...", or "token": "..." are
// ambiguous: they are often code or documentation. Those become CHECK items.
const GENERIC_ASSIGNMENT = /(?:^|[\s{,;(\[])(["']?)((?:[A-Za-z_][A-Za-z0-9_.-]*?)?(?:password|passwd|secret[_-]?key|client[_-]?secret|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|access[_-]?token|auth[_-]?token|bearer[_-]?token|token))\1\s*[:=]\s*(["']?)([^\s"'`,;#()[\]{}]{8,})\3(?=$|[\s,;)\]}])/i;

const DATABASE_URL = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps):\/\/[^\s:/@"'<>]+:([^\s@/"'<>]+)@[^\s"'<>]+/i;

function isPlaceholderSecretValue(value, { codeReference = true } = {}) {
  const v = String(value).trim();
  const lower = v.toLowerCase();

  if (lower.length < 8) return true;
  if (/^(?:null|none|undefined|true|false|password|passwd|secret|token|apikey|api_key|changeme|required|string|number|boolean|redacted)$/i.test(v)) {
    return true;
  }
  if (/^(?:your[_-]|change[_-]?me|replace[_-]?me|example|sample|dummy|fake|placeholder)/i.test(v)) {
    return true;
  }
  if (/(?:example|placeholder|changeme|change_me|notareal|not_real|redacted)/i.test(v) && v.length < 80) {
    return true;
  }
  if (/(?:^|[_-])(?:here|goes[_-]?here)$/i.test(v)) return true;
  if (/[<>{}]|\$\{|\{\{|%[A-Z_]+%/.test(v)) return true;
  if (/^\$[A-Za-z_]/.test(v)) return true;
  if (/(?:process\.env|import\.meta\.env|os\.environ|os\.getenv|deno\.env|getenv|system\.getenv)/i.test(v)) {
    return true;
  }
  // Values like process.env.TOKEN or req.body.password are code references,
  // not literals. Do not apply this to high-confidence token formats, because
  // some real tokens (for example SendGrid keys) contain dots too.
  if (codeReference && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(v)) return true;
  if (/^(.)\1+$/.test(v)) return true;
  if (/(.)\1{7,}/.test(v)) return true;
  if (/x{4,}|\*{3,}/i.test(v)) return true;
  return false;
}

function scanLineInto(line, lineNumber, stopHits, checkHits) {
  if (!line) return;

  for (const rule of STOP_CONTENT_RULES) {
    if (stopHits.has(rule.id)) continue;
    const match = line.match(rule.regex);
    if (!match) continue;
    if (isPlaceholderSecretValue(match[0], { codeReference: false })) continue;
    stopHits.set(rule.id, { line: lineNumber, message: rule.message });
  }

  if (!checkHits.has('generic-assignment')) {
    const match = line.match(GENERIC_ASSIGNMENT);
    if (match && !isPlaceholderSecretValue(match[4])) {
      checkHits.set('generic-assignment', {
        line: lineNumber,
        message: 'possible hard-coded password or API key; confirm it is not a real secret',
      });
    }
  }

  if (!checkHits.has('database-url')) {
    const match = line.match(DATABASE_URL);
    if (match && !isPlaceholderSecretValue(match[1])) {
      checkHits.set('database-url', {
        line: lineNumber,
        message: 'database URL contains a password; confirm it is not a real secret',
      });
    }
  }
}

function findingsFromHits(stopHits, checkHits) {
  const findings = [];
  for (const [id, hit] of stopHits) {
    findings.push({
      level: 'stop',
      id,
      group: 'Secrets in file contents',
      line: hit.line,
      message: hit.message,
    });
  }
  for (const [id, hit] of checkHits) {
    findings.push({
      level: 'check',
      id,
      group: 'Possible hard-coded secrets',
      line: hit.line,
      message: hit.message,
    });
  }
  return findings;
}

function scanText(text) {
  const stopHits = new Map();
  const checkHits = new Map();
  const lines = text.split(/\r\n|\n|\r/);

  for (let i = 0; i < lines.length; i++) {
    scanLineInto(lines[i], i + 1, stopHits, checkHits);
  }
  return findingsFromHits(stopHits, checkHits);
}

function createTextScanner({
  maxWindow = SCAN_WINDOW_CHARS,
  overlap = SCAN_OVERLAP_CHARS,
} = {}) {
  const stopHits = new Map();
  const checkHits = new Map();
  let pending = '';
  let lineNumber = 1;
  let ended = false;

  function write(text) {
    if (ended) throw new Error('Text scanner was already closed');
    if (!text) return;

    pending += text;
    let start = 0;

    for (let i = 0; i < pending.length; i++) {
      const code = pending.charCodeAt(i);
      if (code === 10) { // \n
        scanLineInto(pending.slice(start, i), lineNumber, stopHits, checkHits);
        lineNumber++;
        start = i + 1;
      } else if (code === 13) { // \r
        // Wait for the next chunk so a \r\n pair split across chunks counts
        // as one line break.
        if (i + 1 === pending.length) break;
        scanLineInto(pending.slice(start, i), lineNumber, stopHits, checkHits);
        lineNumber++;
        if (pending.charCodeAt(i + 1) === 10) i++;
        start = i + 1;
      }
    }

    pending = pending.slice(start);

    while (pending.length > maxWindow) {
      scanLineInto(pending, lineNumber, stopHits, checkHits);
      pending = pending.slice(-overlap);
    }
  }

  function end() {
    if (ended) return findingsFromHits(stopHits, checkHits);
    ended = true;

    if (pending.length > 0) {
      const finalLine = pending.endsWith('\r') ? pending.slice(0, -1) : pending;
      scanLineInto(finalLine, lineNumber, stopHits, checkHits);
      pending = '';
    }
    return findingsFromHits(stopHits, checkHits);
  }

  return { write, end };
}

function createByteScanner(options = {}) {
  const scanner = createTextScanner(options);
  let decoder = null;
  let header = Buffer.alloc(0);

  function startDecoder() {
    let bytes = header;
    let encoding = 'utf-8';

    if (bytes.length >= 2) {
      if (bytes[0] === 0xff && bytes[1] === 0xfe) {
        encoding = 'utf-16le';
        bytes = bytes.subarray(2);
      } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
        encoding = 'utf-16be';
        bytes = bytes.subarray(2);
      }
    }

    decoder = new TextDecoder(encoding);
    header = Buffer.alloc(0);
    if (bytes.length > 0) scanner.write(decoder.decode(bytes, { stream: true }));
  }

  function write(chunk) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);

    if (!decoder) {
      header = Buffer.concat([header, buffer]);
      if (header.length < 2) return;
      startDecoder();
      return;
    }

    scanner.write(decoder.decode(buffer, { stream: true }));
  }

  function end() {
    if (!decoder) startDecoder();
    const tail = decoder.decode();
    if (tail) scanner.write(tail);
    return scanner.end();
  }

  return { write, end };
}

// ---------------------------------------------------------------------------
// Reading the staged snapshot from Git
// ---------------------------------------------------------------------------

function runGit(args, cwd, encoding = 'utf8') {
  return spawnSync('git', args, {
    cwd,
    encoding,
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  });
}

function gitText(args, cwd) {
  const result = runGit(args, cwd);
  if (result.error) throw new Error(`Could not run git: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = String(result.stderr || '').trim();
    throw new Error(detail || `git ${args[0]} failed`);
  }
  return result.stdout;
}

function findRepoRoot(startDir) {
  return gitText(['rev-parse', '--show-toplevel'], startDir).replace(/\r?\n$/, '');
}

function getStagedFiles(root) {
  const raw = gitText(
    ['diff', '--cached', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-color'],
    root,
  );
  const parts = raw.split('\0');
  const files = [];

  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (!parts[i]) break;
    files.push({ status: parts[i][0], path: parts[i + 1] });
  }
  return files;
}

function getIndexEntries(root) {
  const raw = gitText(['ls-files', '--stage', '-z'], root);
  const entries = new Map();

  for (const entry of raw.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab === -1) continue;
    const [mode, oid, stage] = entry.slice(0, tab).split(' ');
    const filePath = entry.slice(tab + 1);
    if (stage === '0') entries.set(filePath, { mode, oid });
  }
  return entries;
}

function getBlobSize(root, oid) {
  const size = Number(gitText(['cat-file', '-s', oid], root).trim());
  if (!Number.isFinite(size)) throw new Error('Could not read the size of a staged file');
  return size;
}

function scanBlob(root, oid) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['cat-file', 'blob', oid], {
      cwd: root,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const scanner = createByteScanner();
    let stderr = '';
    let scanError = null;
    let settled = false;

    function fail(error) {
      if (settled) return;
      settled = true;
      reject(error);
    }

    child.stdout.on('data', (chunk) => {
      if (scanError) return;
      try {
        scanner.write(chunk);
      } catch (error) {
        scanError = error;
        child.kill();
      }
    });

    child.stderr.on('data', (chunk) => {
      if (stderr.length < 8192) stderr += chunk.toString('utf8');
    });

    child.on('error', (error) => {
      fail(new Error(`Could not run git: ${error.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      if (scanError) {
        fail(scanError);
        return;
      }
      if (code !== 0) {
        fail(new Error(stderr.trim() || 'Could not read a staged file'));
        return;
      }
      try {
        const findings = scanner.end();
        settled = true;
        resolve(findings);
      } catch (error) {
        fail(error);
      }
    });
  });
}

function splitNulList(raw) {
  if (!raw) return [];
  const parts = raw.split('\0');
  if (parts[parts.length - 1] === '') parts.pop();
  return parts;
}

function countOtherChanges(root) {
  let unstaged = 0;
  let untracked = 0;

  const unstagedResult = runGit(['diff', '--name-only', '-z', '--no-ext-diff'], root);
  if (unstagedResult.status === 0) unstaged = splitNulList(unstagedResult.stdout).length;

  const untrackedResult = runGit(['ls-files', '--others', '--exclude-standard', '-z'], root);
  if (untrackedResult.status === 0) untracked = splitNulList(untrackedResult.stdout).length;

  return { unstaged, untracked };
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

async function auditStagedFiles(root, stagedFiles, indexEntries) {
  const findings = [];

  for (const item of stagedFiles) {
    if (item.status === 'D') continue; // deleting a file cannot leak its contents

    const nameFindings = classifyFilename(item.path);
    findings.push(...nameFindings);

    // A STOP by name (for example .env or a private key) already blocks the
    // commit, so there is no need to read its contents. CHECK findings such as
    // junk files must still be content-scanned so a secret cannot hide inside.
    if (nameFindings.some((finding) => finding.level === 'stop')) continue;

    const entry = indexEntries.get(item.path);
    if (!entry || entry.mode === '160000') continue; // unmerged path or submodule

    const size = getBlobSize(root, entry.oid);
    if (size > LARGE_FILE_BYTES) {
      findings.push({
        level: 'check',
        group: 'Large files',
        file: item.path,
        message: `large file (${formatBytes(size)}); manual check recommended`,
      });
    }

    // Stream every file, regardless of its size, name, or whether it is binary.
    const contentFindings = await scanBlob(root, entry.oid);
    for (const finding of contentFindings) {
      findings.push({ ...finding, file: item.path });
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function sanitizePath(filePath) {
  return String(filePath).replace(/[\x00-\x1f\x7f]/g, (char) => {
    const escaped = JSON.stringify(char).slice(1, -1);
    return escaped;
  });
}

function makePainter(useColor) {
  const wrap = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
  return {
    bold: (text) => wrap('1', text),
    red: (text) => wrap('1;31', text),
    yellow: (text) => wrap('1;33', text),
  };
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function describeOtherChanges(otherChanges) {
  const parts = [];
  if (otherChanges.unstaged > 0) parts.push(plural(otherChanges.unstaged, 'unstaged file'));
  if (otherChanges.untracked > 0) parts.push(plural(otherChanges.untracked, 'untracked file'));
  return parts.join(', ');
}

function renderReport({
  stagedFiles,
  findings = [],
  otherChanges = { unstaged: 0, untracked: 0 },
  useColor = false,
  maxStagedShown = MAX_STAGED_SHOWN,
  maxGroupShown = MAX_GROUP_SHOWN,
}) {
  const paint = makePainter(useColor);
  const lines = [];
  const otherText = describeOtherChanges(otherChanges);

  if (stagedFiles.length === 0) {
    lines.push(paint.bold('Commit guard: no files staged for commit.'));
    lines.push('');
    lines.push('Nothing to check. Only staged files are checked.');
    if (otherText) lines.push(`Not included in this commit: ${otherText}.`);
    return `${lines.join('\n')}\n`;
  }

  lines.push(paint.bold(`Commit guard: ${plural(stagedFiles.length, 'file')} staged for commit`));
  lines.push('');
  lines.push(paint.bold('Will be committed:'));

  for (const item of stagedFiles.slice(0, maxStagedShown)) {
    const label = STATUS_LABELS[item.status] || item.status;
    lines.push(`  ${label.padEnd(11)} ${sanitizePath(item.path)}`);
  }
  if (stagedFiles.length > maxStagedShown) {
    lines.push(`  ... and ${plural(stagedFiles.length - maxStagedShown, 'more staged file')}`);
  }

  lines.push('');
  lines.push(
    otherText
      ? `Only staged files are checked. Not included in this commit: ${otherText}.`
      : 'Only staged files are checked. There are no other unstaged or untracked files.',
  );

  const hasFindings = GROUPS.some((group) => findings.some((finding) => finding.group === group.name));
  if (hasFindings) {
    lines.push('');
    let firstGroup = true;

    for (const group of GROUPS) {
      const items = findings.filter((finding) => finding.group === group.name);
      if (items.length === 0) continue;

      if (!firstGroup) lines.push('');
      firstGroup = false;

      const label = group.level === 'stop' ? paint.red('STOP') : paint.yellow('CHECK');
      const spacing = group.level === 'stop' ? '  ' : ' ';
      lines.push(`${label}${spacing}${paint.bold(group.name)}`);

      for (const finding of items.slice(0, maxGroupShown)) {
        const where = finding.line ? `${sanitizePath(finding.file)}:${finding.line}` : sanitizePath(finding.file);
        lines.push(`  ${where} - ${finding.message}`);
      }
      if (items.length > maxGroupShown) {
        lines.push(`  ... and ${plural(items.length - maxGroupShown, 'more file')} in this group`);
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Asking for confirmation
// ---------------------------------------------------------------------------

function parseAnswer(text) {
  const answer = String(text).trim().toLowerCase();
  if (answer === 'y' || answer === 'yes') return true;
  if (answer === 'n' || answer === 'no') return false;
  return null;
}

function readConsoleLine(fd) {
  let text = '';
  const one = Buffer.alloc(1);

  while (text.length < 128) {
    const count = fs.readSync(fd, one, 0, 1, null);
    if (count === 0) return text === '' ? null : text;

    const code = one[0];
    if (code === 10 || code === 13) return text;
    if (code === 8 || code === 127) {
      text = text.slice(0, -1);
      continue;
    }
    if (code >= 32 && code < 127) text += String.fromCharCode(code);
  }
  return text;
}

/**
 * Returns true (yes), false (no), or null (could not ask).
 * Git does not connect a pre-commit hook's stdin to the terminal, so on a
 * real terminal this reads from the console device directly.
 */
function askYesNo(question, { env = process.env, out = process.stdout, platform = process.platform } = {}) {
  const preset = parseAnswer(env.COMMIT_GUARD_ANSWER);
  if (preset !== null) {
    out.write(`${question}${preset ? 'y' : 'n'} (from COMMIT_GUARD_ANSWER)\n`);
    return preset;
  }

  if (!out.isTTY) return null;

  const device = platform === 'win32' ? '\\\\.\\CONIN$' : '/dev/tty';
  let fd;
  try {
    fd = fs.openSync(device, 'r');
  } catch {
    return null;
  }

  try {
    for (;;) {
      out.write(question);
      let line;
      try {
        line = readConsoleLine(fd);
      } catch {
        out.write('\n');
        return null;
      }
      if (line === null) {
        out.write('\n');
        return null;
      }
      out.write('\n');

      if (line.trim() === '') return false;
      const answer = parseAnswer(line);
      if (answer !== null) return answer;
      out.write('Please type y or n.\n');
    }
  } finally {
    fs.closeSync(fd);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const BYPASS_WARNING = 'If you bypass the guard with --no-verify, none of these checks run and you will not get another warning.\n'
  + 'Do not use it for a real secret.\n';

const HELP = `Commit guard checks the files staged for the current Git commit.

Usage:
  node tools/commit-guard.js
  node tools/commit-guard.js --help

Git runs this automatically before every commit after setup.cmd has been run.
STOP findings always stop the commit. CHECK findings ask for confirmation.
To skip the guard for one commit, run: git commit --no-verify
${BYPASS_WARNING}`;

async function main(argv = process.argv.slice(2), options = {}) {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(HELP);
    return 0;
  }

  const root = findRepoRoot(process.cwd());
  const stagedFiles = getStagedFiles(root);
  const otherChanges = countOtherChanges(root);
  let findings = [];

  if (stagedFiles.length > 0) {
    const indexEntries = getIndexEntries(root);
    findings = await auditStagedFiles(root, stagedFiles, indexEntries);
  }

  const useColor = Boolean(process.stdout.isTTY) && !Object.prototype.hasOwnProperty.call(process.env, 'NO_COLOR');
  const report = renderReport({ stagedFiles, findings, otherChanges, useColor });
  process.stdout.write(report);

  if (stagedFiles.length === 0) return 0;

  const hasStops = findings.some((finding) => finding.level === 'stop');
  const hasChecks = findings.some((finding) => finding.level === 'check');

  if (hasStops) {
    process.stdout.write(
      '\nCommit stopped. Nothing was committed.\n'
      + 'Fix: unstage unwanted files with "git restore --staged <file>", or remove the secret, save the file, and stage it again with "git add <file>".\n'
      + 'If you are sure this is safe, bypass the guard with: git commit --no-verify\n'
      + BYPASS_WARNING,
    );
    return 1;
  }

  if (hasChecks) {
    const question = options.question || 'Commit anyway? [y/N] ';
    const answer = askYesNo(question, { env: options.env, out: options.out, platform: options.platform });

    if (answer === true) {
      process.stdout.write('\nWarnings accepted. Continuing commit.\n');
      return 0;
    }
    if (answer === false) {
      process.stdout.write(
        '\nCommit cancelled. Nothing was committed.\n'
        + 'Fix the flagged files, then commit again. To bypass the guard: git commit --no-verify\n'
        + BYPASS_WARNING,
      );
      return 1;
    }
    process.stdout.write(
      '\nCommit stopped: these warnings need your confirmation, but this terminal cannot ask.\n'
      + 'Nothing was committed. Fix the flagged files, or use git commit --no-verify.\n'
      + BYPASS_WARNING,
    );
    return 1;
  }

  process.stdout.write('\nNo problems found. Continuing commit.\n');
  return 0;
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    process.stderr.write(`Commit guard could not check this commit: ${error.message}\nNothing was committed.\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  LARGE_FILE_BYTES,
  classifyFilename,
  isPlaceholderSecretValue,
  scanText,
  createTextScanner,
  createByteScanner,
  formatBytes,
  sanitizePath,
  renderReport,
  parseAnswer,
  askYesNo,
  countOtherChanges,
  auditStagedFiles,
};
