'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const HOOKS_PATH = '.githooks';

function git(args, cwd) {
  return spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
}

function ask(question) {
  if (!process.stdin.isTTY) return Promise.resolve(null);

  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function main() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) {
    console.error(`Node.js 18 or newer is required. This computer has ${process.version}.`);
    console.error('Install the current Node.js LTS version from https://nodejs.org/ and run setup.cmd again.');
    return 1;
  }

  const rootResult = git(['rev-parse', '--show-toplevel'], process.cwd());
  if (rootResult.status !== 0) {
    console.error('This folder is not inside a Git repository. Run setup.cmd from the project folder.');
    return 1;
  }
  const root = rootResult.stdout.replace(/\r?\n$/, '');
  const hookFile = path.join(root, '.githooks', 'pre-commit');

  if (!fs.existsSync(hookFile)) {
    console.error(`The hook file is missing: ${hookFile}`);
    console.error('Make sure the whole project was copied or cloned, then run setup.cmd again.');
    return 1;
  }

  const currentResult = git(['config', '--get', 'core.hooksPath'], root);
  const current = currentResult.status === 0 ? currentResult.stdout.trim() : '';
  const alreadySet = current.replace(/[\\/]+$/, '') === HOOKS_PATH;

  if (alreadySet) {
    console.log(`Commit guard is already set up for this repository. (Node.js ${process.version})`);
    return 0;
  }

  if (current) {
    console.log('This repository already uses a different hooks folder:');
    console.log(`  core.hooksPath = ${current}`);
    console.log('');
    console.log(`The commit guard needs to change it to "${HOOKS_PATH}".`);
    const answer = await ask('Replace it? [y/N] ');
    if (answer === null) {
      console.error('No terminal is available to ask, so nothing was changed.');
      return 1;
    }
    if (!/^(y|yes)$/i.test(answer.trim())) {
      console.log('Setup cancelled. Nothing was changed.');
      return 1;
    }
  }

  const setResult = git(['config', '--local', 'core.hooksPath', HOOKS_PATH], root);
  if (setResult.status !== 0) {
    console.error(`Could not update the Git configuration: ${(setResult.stderr || '').trim()}`);
    return 1;
  }

  console.log(`Commit guard is ready for this repository. (Node.js ${process.version})`);
  console.log('Next: stage files with "git add", then run "git commit" as usual.');
  return 0;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((error) => {
    console.error(`Setup failed: ${error.message}`);
    process.exitCode = 1;
  });
