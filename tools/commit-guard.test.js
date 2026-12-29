'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const guard = require('./commit-guard.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const GUARD_PATH = path.join(__dirname, 'commit-guard.js');
const SETUP_PATH = path.join(__dirname, 'setup.js');
const HOOKS_DIR = path.join(REPO_ROOT, '.githooks').replace(/\\/g, '/');

// Fake secrets are generated while tests run instead of being written as
// complete token-looking literals in this file.
function token(prefix, length, seed = 'Ab3dE6gH9jK2mN5pQ8rS1tU4vW7xY0z') {
  let body = '';
  while (body.length < length) body += seed + 'cF4iL7oR0uX3aD6gJ9kM2nP5qT8vY1bE';
  return prefix + body.slice(0, length);
}

const FAKE_GITHUB = token('gh' + 'p_', 36);
const FAKE_AWS = 'AK' + 'IA' + 'Q7M2X9K4P8R3T6V1';
const FAKE_PRIVATE_KEY_HEADER = '-----BEGIN ' + 'RSA PRIVATE KEY-----';

// ---------------------------------------------------------------------------
// Helpers for integration tests
// ---------------------------------------------------------------------------

function cleanEnv(extra = {}) {
  const env = { ...process.env, NO_COLOR: '1', ...extra };
  if (!Object.prototype.hasOwnProperty.call(extra, 'COMMIT_GUARD_ANSWER')) {
    delete env.COMMIT_GUARD_ANSWER;
  }
  return env;
}

function runGit(repo, args, { env, input } = {}) {
  return spawnSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: cleanEnv(env),
    input,
    windowsHide: true,
  });
}

function gitOk(repo, args) {
  const result = runGit(repo, args);
  assert.equal(result.status, 0, `git ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function runGuard(repo, { env } = {}) {
  return spawnSync(process.execPath, [GUARD_PATH], {
    cwd: repo,
    encoding: 'utf8',
    env: cleanEnv(env),
    windowsHide: true,
  });
}

function initRepo(t, prefix = 'commit-guard-') {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  gitOk(repo, ['init', '-q']);
  gitOk(repo, ['config', 'user.name', 'Test User']);
  gitOk(repo, ['config', 'user.email', 'test@example.invalid']);
  return repo;
}

function useGuardHook(repo) {
  gitOk(repo, ['config', 'core.hooksPath', HOOKS_DIR]);
}

function write(repo, relativePath, content) {
  const fullPath = path.join(repo, ...relativePath.split('/'));
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
}

function commitCount(repo) {
  const result = runGit(repo, ['rev-list', '--count', 'HEAD']);
  return result.status === 0 ? Number(result.stdout.trim()) : 0;
}

function commit(repo, message, options = {}) {
  return runGit(repo, ['commit', '-m', message], options);
}

function combined(result) {
  return `${result.stdout}\n${result.stderr}`;
}

function assertBypassWarning(output) {
  assert.match(
    output,
    /If you bypass the guard with --no-verify, none of these checks run and you will not get another warning\.\nDo not use it for a real secret\./,
  );
}

function setupCopy(repo, t) {
  write(repo, 'tools/setup.js', fs.readFileSync(SETUP_PATH, 'utf8'));
  write(repo, '.githooks/pre-commit', fs.readFileSync(path.join(REPO_ROOT, '.githooks', 'pre-commit'), 'utf8'));
}

// ---------------------------------------------------------------------------
// Unit tests: filenames
// ---------------------------------------------------------------------------

test('classifyFilename flags likely secret files as STOP', () => {
  for (const file of [
    '.env',
    '.env.local',
    '.env.production',
    'config/.env',
    'abc.env',
    'prod.env',
    'local.env',
    'prod.env.local',
    'config/app.env.production',
    'ABC.ENV',
    '.envrc',
    '.npmrc',
    '.git-credentials',
    'credentials.json',
    'config/secrets.yaml',
    'certs/server.pem',
    'keys/private.key',
    'keys/app.p12',
    'id_rsa',
    'id_ed25519',
    '.ssh/id_rsa_backup',
    'service-account-key.json',
    'client_secret_123.apps.googleusercontent.com.json',
  ]) {
    const findings = guard.classifyFilename(file);
    assert.equal(findings.length, 1, file);
    assert.equal(findings[0].level, 'stop', file);
    assert.equal(findings[0].group, 'Sensitive files', file);
  }
});

test('classifyFilename allows example env files and public keys', () => {
  for (const file of [
    '.env.example',
    '.env.sample',
    '.env.template',
    '.env.dist',
    'abc.env.example',
    'prod.env.sample',
    'prod.env.template',
    'prod.env.dist',
    'id_rsa.pub',
    'notes.txt',
    'src/tokenizer.js',
    'src/secrets.js',
  ]) {
    assert.deepEqual(guard.classifyFilename(file), [], file);
  }
});

test('classifyFilename flags junk and generated files as CHECK', () => {
  const cases = new Map([
    ['node_modules/pkg/index.js', /node_modules/],
    ['web/node_modules/pkg/index.js', /node_modules/],
    ['dist/app.js', /dist/],
    ['coverage/lcov.info', /coverage/],
    ['src/__pycache__/app.cpython-312.pyc', /__pycache__/],
    ['.venv/lib/python3.12/site.py', /\.venv/],
    ['Thumbs.db', /thumbnail/],
    ['.DS_Store', /macOS/],
    ['desktop.ini', /Windows/],
    ['npm-debug.log', /log file/],
    ['src/notes.txt~', /backup file/],
    ['backup/app.bak', /backup file/],
    ['.app.swp', /swap file/],
    ['tsconfig.tsbuildinfo', /build cache/],
  ]);

  for (const [file, expected] of cases) {
    const findings = guard.classifyFilename(file);
    assert.equal(findings.length, 1, file);
    assert.equal(findings[0].level, 'check', file);
    assert.equal(findings[0].group, 'Unnecessary or generated files', file);
    assert.match(findings[0].message, expected, file);
  }
});

// ---------------------------------------------------------------------------
// Unit tests: content
// ---------------------------------------------------------------------------

test('scanText detects high-confidence secret formats without needing real secrets', () => {
  const cases = [
    ['private-key', '-----BEGIN ' + 'RSA PRIVATE KEY-----'],
    ['github-token', 'const x = "' + token('gh' + 'p_', 36) + '";'],
    ['github-fine-grained-token', 'const x = "' + token('github' + '_pat_', 30) + '";'],
    ['aws-access-key', 'const x = "' + token('AK' + 'IA', 16, 'Q7M2X9K4P8R3T6V1AB5C') + '";'],
    ['slack-token', 'const x = "' + token('xox' + 'b-', 24) + '";'],
    ['stripe-live-key', 'const x = "' + token('sk_' + 'live_', 24) + '";'],
    ['google-api-key', 'const x = "' + token('AI' + 'za', 35) + '";'],
    ['npm-token', 'const x = "' + token('npm_', 36) + '";'],
    ['gitlab-token', 'const x = "' + token('gl' + 'pat-', 24) + '";'],
    ['anthropic-key', 'const x = "' + token('sk-' + 'ant-', 28) + '";'],
    ['openai-key', 'const x = "' + token('sk-' + 'proj-', 28) + '";'],
    ['sendgrid-key', 'const x = "' + token('SG.', 22) + '.' + token('', 43, 'Z9yX8wV7uT6sR5qP4oN3mL2kJ1iH0gF') + '";'],
    ['pypi-token', 'const x = "' + token('pypi-', 24) + '";'],
  ];

  for (const [id, line] of cases) {
    const findings = guard.scanText(['const first = true;', '', line].join('\n'));
    const match = findings.find((finding) => finding.id === id);
    assert.ok(match, `expected a finding for ${id}`);
    assert.equal(match.level, 'stop', id);
    assert.equal(match.group, 'Secrets in file contents', id);
    assert.equal(match.line, 3, id);
    assert.ok(!match.message.includes('ghp_'), 'messages must not contain the matched secret');
  }
});

test('scanText ignores obvious placeholder tokens and credential examples', () => {
  const text = [
    'const a = "' + token('gh' + 'p_', 36, 'x'.repeat(40)) + '";',
    'const b = "' + 'AK' + 'IA' + 'IOSFODNN7EXAMPLE' + '";',
    'const c = "' + token('sk-' + 'proj-', 28, 'exampleplaceholder0000000000000') + '";',
    'password = "your_password_here"',
    'API_KEY=changeme12345',
    'token=process.env.GITHUB_TOKEN',
  ].join('\n');

  assert.deepEqual(guard.scanText(text), []);
});

test('scanText reports ambiguous assignments and database URLs as CHECK', () => {
  const findings = guard.scanText([
    'const app = true;',
    'password = "hunter2hunter2"',
    'const url = "' + ['postgres', '://app:', 's3cretPassw0rd', '@db.example.com/app'].join('') + '";',
  ].join('\n'));

  const generic = findings.find((finding) => finding.id === 'generic-assignment');
  assert.ok(generic);
  assert.equal(generic.level, 'check');
  assert.equal(generic.group, 'Possible hard-coded secrets');
  assert.equal(generic.line, 2);

  const database = findings.find((finding) => finding.id === 'database-url');
  assert.ok(database);
  assert.equal(database.level, 'check');
  assert.equal(database.line, 3);
});

test('scanText does not flag ordinary variable names or placeholder URLs', () => {
  const text = [
    'const tokenizer = loadTokenizer();',
    'const passwordHash = createHash(password);',
    'const example = "' + ['postgres', '://user:', 'password', '@localhost/app'].join('') + '";',
    'apiKey = getApiKey()',
  ].join('\n');

  assert.deepEqual(guard.scanText(text), []);
});

test('byte scanner finds secrets in UTF-8, UTF-16, and binary data split across chunks', () => {
  const text = 'key = "' + FAKE_GITHUB + '"\n';
  const cases = [
    Buffer.from(text, 'utf8'),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]),
    Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]),
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]), Buffer.from(' ' + FAKE_GITHUB + ' ', 'latin1')]),
  ];

  for (const bytes of cases) {
    const scanner = guard.createByteScanner();
    for (let i = 0; i < bytes.length; i += 3) {
      scanner.write(bytes.subarray(i, i + 3));
    }
    const findings = scanner.end();
    const hit = findings.find((finding) => finding.id === 'github-token');
    assert.ok(hit, 'expected a GitHub token finding');
    assert.equal(hit.level, 'stop');
  }
});

test('text scanner catches secrets across chunks and long-line windows, and counts CRLF lines', () => {
  const split = guard.createTextScanner();
  split.write('first\r');
  split.write('\nconst x = "' + FAKE_GITHUB.slice(0, 15));
  split.write(FAKE_GITHUB.slice(15) + '";\r');
  split.write('\n');
  const splitHit = split.end().find((finding) => finding.id === 'github-token');
  assert.ok(splitHit);
  assert.equal(splitHit.line, 2);

  const longLine = guard.createTextScanner({ maxWindow: 32, overlap: 16 });
  longLine.write('x'.repeat(50) + ' "' + FAKE_GITHUB.slice(0, 10));
  longLine.write(FAKE_GITHUB.slice(10) + '"');
  const longHit = longLine.end().find((finding) => finding.id === 'github-token');
  assert.ok(longHit, 'expected a token split across the long-line window boundary');
  assert.equal(longHit.line, 1);
});

// ---------------------------------------------------------------------------
// Unit tests: report rendering
// ---------------------------------------------------------------------------

test('renderReport summarizes very long staged lists and finding groups', () => {
  const stagedFiles = Array.from({ length: 45 }, (_, index) => ({
    status: 'A',
    path: `file-${index + 1}.txt`,
  }));
  const findings = Array.from({ length: 8 }, (_, index) => ({
    level: 'check',
    group: 'Unnecessary or generated files',
    file: `node_modules/pkg/file-${index + 1}.js`,
    message: 'inside node_modules/ (dependency folder)',
  }));

  const report = guard.renderReport({
    stagedFiles,
    findings,
    otherChanges: { unstaged: 0, untracked: 0 },
  });

  assert.match(report, /Commit guard: 45 files staged for commit/);
  assert.match(report, /\.\.\. and 5 more staged files/);
  assert.match(report, /CHECK Unnecessary or generated files/);
  assert.match(report, /\.\.\. and 2 more files in this group/);
  assert.ok(!/\x1b\[/.test(report), 'color should be off by default');
});

test('renderReport describes what is not included in the commit', () => {
  const report = guard.renderReport({
    stagedFiles: [{ status: 'M', path: 'README.md' }],
    findings: [],
    otherChanges: { unstaged: 1, untracked: 2 },
  });

  assert.match(report, /Only staged files are checked\. Not included in this commit: 1 unstaged file, 2 untracked files\./);
});

// ---------------------------------------------------------------------------
// Integration tests: the real CLI and the real Git hook
// ---------------------------------------------------------------------------

test('--help shows the bypass warning', () => {
  const result = spawnSync(process.execPath, [GUARD_PATH, '--help'], {
    encoding: 'utf8',
    env: cleanEnv(),
    windowsHide: true,
  });

  assert.equal(result.status, 0, combined(result));
  assert.match(result.stdout, /node tools\/commit-guard\.js --help/);
  assertBypassWarning(result.stdout);
});

test('a clean commit is allowed and the installed hook lets it through', (t) => {
  const repo = initRepo(t);
  write(repo, 'README.md', '# Demo\n');
  gitOk(repo, ['add', 'README.md']);
  useGuardHook(repo);

  const result = commit(repo, 'first commit');
  const output = combined(result);
  assert.equal(result.status, 0, output);
  assert.match(output, /added\s+README\.md/);
  assert.match(output, /No problems found\. Continuing commit\./);
  assert.equal(commitCount(repo), 1);
});

test('an .env file stops the commit, and untracked secrets are never inspected or printed', (t) => {
  const repo = initRepo(t);
  const blockedValue = 'not-printed-because-file-is-blocked-by-name';
  write(repo, 'README.md', '# Demo\n');
  write(repo, '.env', `APP_PASSWORD=${blockedValue}\n`);
  write(repo, 'leak.txt', `GITHUB_TOKEN=${FAKE_GITHUB}\n`);
  gitOk(repo, ['add', 'README.md', '.env']);
  useGuardHook(repo);

  const result = commit(repo, 'add config');
  const output = combined(result);

  assert.notEqual(result.status, 0);
  assert.match(output, /STOP  Sensitive files/);
  assert.match(output, /\.env - environment file may contain secrets/);
  assert.match(output, /Commit stopped\. Nothing was committed\./);
  assertBypassWarning(output);
  assert.match(output, /Only staged files are checked\. Not included in this commit: 1 untracked file\./);
  assert.ok(!output.includes('leak.txt'), 'untracked files should not be listed as staged or flagged');
  assert.ok(!output.includes(blockedValue), 'file contents should not be echoed');
  assert.ok(!output.includes(FAKE_GITHUB), 'secret values should not be echoed');
  assert.equal(commitCount(repo), 0);
});

test('a token in a staged file stops the commit and reports only its location and type', (t) => {
  const repo = initRepo(t);
  write(repo, 'src/config.js', [
    'export const app = {',
    '  name: "demo",',
    `  token: "${FAKE_GITHUB}",`,
    '};',
  ].join('\n'));
  gitOk(repo, ['add', 'src/config.js']);
  useGuardHook(repo);

  const result = commit(repo, 'add config');
  const output = combined(result);

  assert.notEqual(result.status, 0);
  assert.match(output, /STOP  Secrets in file contents/);
  assert.match(output, /src\/config\.js:3 - looks like a GitHub token/);
  assert.match(output, /Commit stopped\. Nothing was committed\./);
  assert.ok(!output.includes(FAKE_GITHUB), 'the token itself must never be printed');
  assert.equal(commitCount(repo), 0);
});

test('CHECK findings stop when no terminal is available, cancel on n, and continue on y', (t) => {
  const repo = initRepo(t);
  write(repo, 'node_modules/pkg/index.js', 'module.exports = 1;\n');
  write(repo, 'debug.log', 'debugging\n');
  gitOk(repo, ['add', 'node_modules/pkg/index.js', 'debug.log']);
  useGuardHook(repo);

  const noTerminal = commit(repo, 'with junk');
  const noTerminalOutput = combined(noTerminal);
  assert.notEqual(noTerminal.status, 0);
  assert.match(noTerminalOutput, /CHECK Unnecessary or generated files/);
  assert.match(noTerminalOutput, /node_modules\/pkg\/index\.js - inside node_modules\/ \(dependency folder\)/);
  assert.match(noTerminalOutput, /debug\.log - log file/);
  assert.match(noTerminalOutput, /terminal cannot ask/);
  assertBypassWarning(noTerminalOutput);
  assert.equal(commitCount(repo), 0);

  const declined = commit(repo, 'with junk', { env: { COMMIT_GUARD_ANSWER: 'n' } });
  const declinedOutput = combined(declined);
  assert.notEqual(declined.status, 0);
  assert.match(declinedOutput, /Commit anyway\? \[y\/N\] n \(from COMMIT_GUARD_ANSWER\)/);
  assert.match(declinedOutput, /Commit cancelled\. Nothing was committed\./);
  assertBypassWarning(declinedOutput);
  assert.equal(commitCount(repo), 0);

  const accepted = commit(repo, 'with junk', { env: { COMMIT_GUARD_ANSWER: 'y' } });
  const acceptedOutput = combined(accepted);
  assert.equal(accepted.status, 0, acceptedOutput);
  assert.match(acceptedOutput, /Commit anyway\? \[y\/N\] y \(from COMMIT_GUARD_ANSWER\)/);
  assert.match(acceptedOutput, /Warnings accepted\. Continuing commit\./);
  assert.ok(!/If you bypass the guard/.test(acceptedOutput), 'accepted warnings should not show the bypass text');
  assert.equal(commitCount(repo), 1);
});

test('secrets inside junk and binary files still stop the commit when y is set', (t) => {
  const repo = initRepo(t);
  write(repo, 'node_modules/pkg/index.js', `module.exports = "${FAKE_GITHUB}";\n`);
  write(repo, 'debug.log', 'debugging\n');
  write(
    repo,
    'src/__pycache__/app.cpython-312.pyc',
    Buffer.concat([Buffer.from([0x00, 0x89, 0x50, 0x4e, 0x47]), Buffer.from(' ' + FAKE_GITHUB + ' ', 'latin1')]),
  );
  gitOk(repo, ['add', 'node_modules/pkg/index.js', 'debug.log', 'src/__pycache__/app.cpython-312.pyc']);
  useGuardHook(repo);

  const result = commit(repo, 'with junk and secrets', { env: { COMMIT_GUARD_ANSWER: 'y' } });
  const output = combined(result);

  assert.notEqual(result.status, 0);
  assert.match(output, /STOP  Secrets in file contents/);
  assert.match(output, /node_modules\/pkg\/index\.js:1 - looks like a GitHub token/);
  assert.match(output, /src\/__pycache__\/app\.cpython-312\.pyc(?::\d+)? - looks like a GitHub token/);
  assert.match(output, /CHECK Unnecessary or generated files/);
  assert.match(output, /debug\.log - log file/);
  assert.ok(!/Commit anyway\?/.test(output), 'a STOP finding must not offer a y/N prompt');
  assert.ok(!output.includes(FAKE_GITHUB), 'the token itself must never be printed');
  assert.equal(commitCount(repo), 0);
});

test('other environment file names such as abc.env stop the commit', (t) => {
  const repo = initRepo(t);
  write(repo, 'abc.env', 'APP_MODE=local\n');
  gitOk(repo, ['add', 'abc.env']);
  useGuardHook(repo);

  const result = commit(repo, 'add abc.env');
  const output = combined(result);

  assert.notEqual(result.status, 0);
  assert.match(output, /STOP  Sensitive files/);
  assert.match(output, /abc\.env - environment file may contain secrets/);
  assert.match(output, /Commit stopped\. Nothing was committed\./);
  assert.equal(commitCount(repo), 0);
});

test('normal staged files are listed, and unstaged edits and untracked files are reported as not included', (t) => {
  const repo = initRepo(t);
  write(repo, 'README.md', '# Original\n');
  write(repo, 'staged.md', 'one\n');
  gitOk(repo, ['add', 'README.md', 'staged.md']);
  gitOk(repo, ['commit', '--no-verify', '-m', 'initial']);

  write(repo, 'README.md', '# Edited and staged\n');
  gitOk(repo, ['add', 'README.md']);
  write(repo, 'staged.md', 'changed after staging\n');
  write(repo, 'notes.txt', 'not staged\n');

  const result = runGuard(repo);
  const output = combined(result);

  assert.equal(result.status, 0, output);
  assert.match(output, /modified\s+README\.md/);
  assert.match(output, /Only staged files are checked\. Not included in this commit: 1 unstaged file, 1 untracked file\./);
  assert.match(output, /No problems found\. Continuing commit\./);
  assert.ok(!output.includes('notes.txt'));
});

test('deleting a sensitive file is allowed because the deletion cannot leak it', (t) => {
  const repo = initRepo(t);
  write(repo, '.env', 'OLD_SECRET=abc\n');
  gitOk(repo, ['add', '.env']);
  gitOk(repo, ['commit', '--no-verify', '-m', 'old commit']);

  fs.unlinkSync(path.join(repo, '.env'));
  gitOk(repo, ['add', '-A']);

  const result = runGuard(repo);
  const output = combined(result);
  assert.equal(result.status, 0, output);
  assert.match(output, /deleted\s+\.env/);
  assert.ok(!/STOP/.test(output));
  assert.match(output, /No problems found\. Continuing commit\./);
});

test('an ambiguous hard-coded password is a CHECK finding at its line number', (t) => {
  const repo = initRepo(t);
  write(repo, 'settings.py', ['DEBUG = True', 'password = "hunter2hunter2"', ''].join('\n'));
  gitOk(repo, ['add', 'settings.py']);

  const result = runGuard(repo, { env: { COMMIT_GUARD_ANSWER: 'n' } });
  const output = combined(result);

  assert.notEqual(result.status, 0);
  assert.match(output, /CHECK Possible hard-coded secrets/);
  assert.match(output, /settings\.py:2 - possible hard-coded password or API key/);
  assert.ok(!output.includes('hunter2hunter2'), 'the password value must not be printed');
});

test('large files are CHECK warnings, but secrets inside them still STOP even when y is set', (t) => {
  const repo = initRepo(t);
  const twoMB = 2 * 1024 * 1024;
  write(repo, 'big.bin', 'a'.repeat(twoMB + 10));
  write(repo, 'huge.txt', ' '.repeat(twoMB + 10) + FAKE_GITHUB);
  gitOk(repo, ['add', 'big.bin', 'huge.txt']);

  const result = runGuard(repo, { env: { COMMIT_GUARD_ANSWER: 'y' } });
  const output = combined(result);

  assert.notEqual(result.status, 0);
  assert.match(output, /STOP  Secrets in file contents/);
  assert.match(output, /huge\.txt:1 - looks like a GitHub token/);
  assert.match(output, /CHECK Large files/);
  assert.match(output, /big\.bin - large file \(2\.0 MB\); manual check recommended/);
  assert.match(output, /huge\.txt - large file \(2\.0 MB\); manual check recommended/);
  assert.ok(!/Commit anyway\?/.test(output), 'a STOP finding must not offer a y/N prompt');
  assert.ok(!output.includes(FAKE_GITHUB), 'the token itself must never be printed');
});

test('a large file without secrets stays CHECK and can still be committed with y', (t) => {
  const repo = initRepo(t);
  write(repo, 'big.txt', 'a'.repeat(2 * 1024 * 1024 + 10));
  gitOk(repo, ['add', 'big.txt']);
  useGuardHook(repo);

  const result = commit(repo, 'add big file', { env: { COMMIT_GUARD_ANSWER: 'y' } });
  const output = combined(result);

  assert.equal(result.status, 0, output);
  assert.match(output, /CHECK Large files/);
  assert.match(output, /big\.txt - large file \(2\.0 MB\); manual check recommended/);
  assert.match(output, /Commit anyway\? \[y\/N\] y \(from COMMIT_GUARD_ANSWER\)/);
  assert.match(output, /Warnings accepted\. Continuing commit\./);
  assert.equal(commitCount(repo), 1);
});

test('files with spaces and non-ASCII names are handled correctly', (t) => {
  const repo = initRepo(t);
  write(repo, 'notes/hello world.txt', 'hello\n');
  write(repo, 'notes/caf\u00e9.txt', 'coffee\n');
  gitOk(repo, ['add', 'notes']);

  const result = runGuard(repo);
  const output = combined(result);

  assert.equal(result.status, 0, output);
  assert.match(output, /notes\/hello world\.txt/);
  assert.match(output, /notes\/caf\u00e9\.txt/);
});

// ---------------------------------------------------------------------------
// Setup script
// ---------------------------------------------------------------------------

test('setup.js configures only this repository and is safe to run twice', (t) => {
  const repo = initRepo(t);
  setupCopy(repo, t);

  const first = spawnSync(process.execPath, [path.join(repo, 'tools', 'setup.js')], {
    cwd: repo,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(first.status, 0, combined(first));
  assert.match(first.stdout, /Commit guard is ready/);
  assert.equal(gitOk(repo, ['config', '--local', '--get', 'core.hooksPath']).trim(), '.githooks');

  const second = spawnSync(process.execPath, [path.join(repo, 'tools', 'setup.js')], {
    cwd: repo,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(second.status, 0, combined(second));
  assert.match(second.stdout, /already set up/);
});

test('setup.js plus a relative .githooks path runs the guard in a repository whose path contains spaces', (t) => {
  const repo = initRepo(t, 'commit guard ');
  setupCopy(repo, t);
  write(repo, 'tools/commit-guard.js', fs.readFileSync(GUARD_PATH, 'utf8'));

  const setupResult = spawnSync(process.execPath, [path.join(repo, 'tools', 'setup.js')], {
    cwd: repo,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(setupResult.status, 0, combined(setupResult));
  assert.equal(gitOk(repo, ['config', '--local', '--get', 'core.hooksPath']).trim(), '.githooks');

  write(repo, 'README.md', '# Demo\n');
  gitOk(repo, ['add', 'README.md']);
  const allowed = commit(repo, 'allowed commit');
  assert.equal(allowed.status, 0, combined(allowed));
  assert.match(combined(allowed), /Commit guard: 1 file staged for commit/);
  assert.match(combined(allowed), /No problems found\. Continuing commit\./);
  assert.equal(commitCount(repo), 1);

  write(repo, '.env', 'SOMETHING=value\n');
  gitOk(repo, ['add', '.env']);
  const blocked = commit(repo, 'blocked commit');
  assert.notEqual(blocked.status, 0);
  assert.match(combined(blocked), /STOP  Sensitive files/);
  assert.equal(commitCount(repo), 1);
});

test('setup.js does not silently replace a different hooks folder', (t) => {
  const repo = initRepo(t);
  setupCopy(repo, t);
  gitOk(repo, ['config', '--local', 'core.hooksPath', '.other-hooks']);

  const result = spawnSync(process.execPath, [path.join(repo, 'tools', 'setup.js')], {
    cwd: repo,
    encoding: 'utf8',
    windowsHide: true,
  });

  assert.notEqual(result.status, 0);
  assert.match(combined(result), /already uses a different hooks folder/);
  assert.equal(gitOk(repo, ['config', '--local', '--get', 'core.hooksPath']).trim(), '.other-hooks');
});
