# Commit Guard

A small safety check that runs automatically before every `git commit`.

It shows you the files that are about to be committed, stops when something looks like a secret, and asks for confirmation when something looks unnecessary. It never edits, deletes, or stages files for you.

## Setup (once per clone)

You need:

- Windows with Git for Windows
- Node.js 18 or newer (check with `node --version`). The guard uses only built-in Node.js features, so there are no npm packages to install.

Then:

1. Double-click `setup.cmd` in this folder, or run `.\setup.cmd` from a terminal.
2. Setup checks that Node.js is available and points Git's `core.hooksPath` setting at `.githooks` for this repository only.
3. If this repository already uses a different hooks folder, setup shows it and asks before changing anything.

After setup, commit normally:

```text
git add README.md
git commit -m "Update README"
```

Git hooks are local settings, so run `setup.cmd` once after every fresh clone.

## Reading the result

| Label | What happens |
| --- | --- |
| `OK` (no label) | Nothing looks wrong. The commit continues. |
| `CHECK` | Something is suspicious or probably unnecessary. The guard explains why and asks `Commit anyway? [y/N]`. Only `y` or `yes` continues. |
| `STOP` | Something looks like a real secret. The commit is stopped. |

A typical stopped commit looks like this:

```text
Commit guard: 3 files staged for commit

Will be committed:
  modified    README.md
  added       src/app.js
  added       .env

Only staged files are checked. There are no other unstaged or untracked files.

STOP  Sensitive files
  .env - environment file may contain secrets

Commit stopped. Nothing was committed.
Fix: unstage unwanted files with "git restore --staged <file>", or remove the secret, save the file, and stage it again with "git add <file>".
If you are sure this is safe, bypass the guard with: git commit --no-verify
```

The guard prints the file name, line number, and type of problem. It never prints the secret value itself.

### Only staged files are checked

Git commits what is staged, not everything in your folder. The guard reads that same staged snapshot, so:

- untracked files are not committed and are not inspected;
- edits you made after staging are not committed and are not inspected;
- if there are unstaged or untracked files, the report tells you how many are being left out.

The `Will be committed:` list shows every staged file for normal-sized commits. If more than 40 files are staged, it shows the first 40 and a count of the rest so the warnings stay visible.

## What it stops or checks

### STOP: looks like a secret

The commit does not happen.

- **Sensitive file names:** `.env` and `.env.local`-style files, `.envrc`, `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`, `credentials.json` / `.yml` / `.yaml`, `secrets.json` / `.yml` / `.yaml`, private key and certificate store files (`.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.ppk`, `.kdbx`, `.secret`), SSH private keys (`id_rsa`, `id_ed25519`, and similar), service-account key files, and client-secret JSON files.
- **Secret patterns in file contents:** private key blocks, GitHub tokens, AWS access key IDs, Slack tokens, Stripe live secret keys, Google API keys, npm tokens, GitLab tokens, Anthropic and OpenAI-style API keys, SendGrid keys, and PyPI tokens.

Safe example files such as `.env.example`, `.env.sample`, `.env.template`, and `.env.dist` are allowed by name, and public keys such as `id_rsa.pub` are allowed. Their contents are still checked for real-looking tokens.

Obvious placeholders (for example, values containing `example`, `changeme`, `your_`, or `xxxx`) are ignored so documentation and sample files do not trigger false alarms.

### CHECK: probably unnecessary or worth a second look

The guard asks before continuing.

- **Unnecessary or generated files:** inside `node_modules/`, `bower_components/`, `dist/`, `build/`, `out/`, `coverage/`, `.next/`, `.nuxt/`, `.output/`, `.svelte-kit/`, `.cache/`, `.parcel-cache/`, `.pytest_cache/`, `.mypy_cache/`, `.ruff_cache/`, `__pycache__/`, `.tox/`, `.venv/`, `venv/`, or `target/`; OS metadata such as `.DS_Store`, `Thumbs.db`, and `desktop.ini`; logs, temporary files, backups, editor swap files, `.tsbuildinfo`, and compiled Python files.
- **Large files:** anything over 1 MB. Files between 1 MB and 2 MB are also content-scanned. Files over 2 MB are flagged as large, but their contents are **not** scanned.
- **Ambiguous secrets in file contents:** assignments such as `password = "..."`, `API_KEY=...`, or `token: "..."`, and database URLs containing a password. These are often legitimate code or documentation, so they ask instead of stopping. Obvious placeholders and references such as `process.env.API_KEY` are ignored.

Deleting a sensitive file is allowed, because removing it from the commit cannot leak its contents.

## Fixing a warning

**Unstage a file you did not mean to commit:**

```text
git restore --staged path/to/file
```

This removes the file from the commit but leaves your copy in the folder. To stop Git from suggesting it again, add its name or pattern to `.gitignore` (for example, a line containing `.env`).

**Remove a secret from a file:** edit the file, save it, then run `git add path/to/file` and commit again.

**If a real secret was already committed or pushed earlier:** removing it in a later commit does not erase it from Git history. Change or revoke that secret as well.

**If you are sure the warning is wrong:** answer `y` at a `CHECK` prompt, or skip the guard for that one commit:

```text
git commit --no-verify
```

`--no-verify` skips every check for that commit. Do not use it for a real secret.

The `CHECK` question prompt works in PowerShell and Command Prompt. If Git runs without a terminal where it can ask a question (for example, some GUI clients), `CHECK` stops safely instead of hanging. Run the commit from PowerShell or Command Prompt to answer the prompt, or use the `COMMIT_GUARD_ANSWER` setting below.

## Turning it off and running tests

Remove the guard from this repository:

```text
git config --unset core.hooksPath
```

If setup replaced an existing hooks folder, set that old value again. To simply skip checks for one commit, use `git commit --no-verify`.

Run the automated tests (they use temporary repositories and fake secrets):

```text
node --test tools/commit-guard.test.js
```

For scripts that need to answer `CHECK` without a terminal, set `COMMIT_GUARD_ANSWER` to `y` or `n` for that command. In PowerShell:

```powershell
$env:COMMIT_GUARD_ANSWER = "y"; git commit -m "message"; Remove-Item Env:COMMIT_GUARD_ANSWER
```

## Files in this tool

- `.githooks/pre-commit` - the small launcher Git runs before a commit
- `tools/commit-guard.js` - the checks, report, and confirmation prompt
- `tools/setup.js` - repository setup logic used by `setup.cmd`
- `setup.cmd` - Windows setup launcher
- `tools/commit-guard.test.js` - automated tests
- `.gitattributes` - keeps the hook script's line endings correct on Windows

## Limits

- This is a pattern-based warning tool, not a complete secret scanner. It can miss unusual secrets and can occasionally flag harmless text.
- It checks the current commit, not secrets already in Git history.
- File contents above 2 MB are not scanned.
- Files already flagged by name (for example, `.env` or files inside `node_modules/`) are not also content-scanned, because they are already stopped or need confirmation.
- A hook runs only for the repository where `setup.cmd` was run, and `git commit --no-verify` bypasses it.
