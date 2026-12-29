# Commit Guard

Commit Guard is a small Windows tool that runs before every `git commit`. It shows which files are about to be committed, stops when something looks like a secret, and asks for confirmation when something looks unnecessary. It never edits, deletes, or stages files, and it never prints secret values.

## The problem

Git commits only the files that are staged, not everything in the folder. Beginners can think they are committing one file, while an `.env` file, an API token, `node_modules/`, or a log file is also staged. Git does not warn about this, so the secret or extra file can end up in the project's history.

Commit Guard focuses on that moment before the commit: the beginner is not sure which files will be included, or whether one of them contains something private.

## Your tool

Commit Guard is a pre-commit hook for Windows. Before Git creates a commit, it:

- lists the staged files that will actually be committed, and says how many unstaged or untracked files will be left out;
- stops (`STOP`) when a staged file looks like a real secret, such as `.env`, a private key, or a GitHub token;
- asks `y/N` (`CHECK`) when a staged file looks unnecessary or suspicious, such as `node_modules/`, a log file, a file over 1 MB, or an ambiguous `password = "..."` assignment;
- lets clean commits pass.

It checks only the staged snapshot, and uses only built-in Node.js features, so there are no npm packages to install.

## How to run it

### What you need

- Windows with Git for Windows
- Node.js 18 or newer (check with `node --version`)

### Download and set up

1. Clone the repository and enter its folder:

   ```text
   git clone https://github.com/AkshayRaiCSE/sosc-challenge-2.git
   cd sosc-challenge-2
   ```

   If you downloaded the repository as a ZIP instead, extract it, open a terminal in that folder, run `git init`, and then continue with step 2. A ZIP download does not include the `.git` folder, so without `git init` it is not a Git repository.

2. Enable the guard in this clone. Double-click `setup.cmd`, or run `.\setup.cmd` from PowerShell or Command Prompt.

   Setup checks that Node.js is available and points Git's `core.hooksPath` setting at `.githooks` for this repository only. If the repository already uses a different hooks folder, setup shows it and asks before changing anything.

3. Commit normally. The guard runs before each commit:

   ```text
   git add README.md
   git commit -m "Update README"
   ```

   For a quick clean test, create a new file instead:

   ```text
   echo Hello > hello.txt
   git add hello.txt
   git commit -m "Test commit guard"
   ```

   The guard should list `hello.txt`, say `No problems found. Continuing commit.`, and allow the commit. You can remove `hello.txt` afterward with `git rm hello.txt` and commit again.

4. Optional: run the automated tests. They use temporary repositories and fake secrets, so they do not touch your commits:

   ```text
   node --test tools/commit-guard.test.js
   ```

   All 27 tests should pass.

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

The commit does not happen. A `STOP` always wins over a `CHECK`: if a junk or large file also contains a secret, the commit is blocked and the `y/N` prompt is not offered.

- **Sensitive file names:** environment files such as `.env`, `.env.local`, `abc.env`, and `prod.env.local`; `.envrc`, `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`, `credentials.json` / `.yml` / `.yaml`, `secrets.json` / `.yml` / `.yaml`, private key and certificate store files (`.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.ppk`, `.kdbx`, `.secret`), SSH private keys (`id_rsa`, `id_ed25519`, and similar), service-account key files, and client-secret JSON files.
- **Secret patterns in file contents:** private key blocks, GitHub tokens, AWS access key IDs, Slack tokens, Stripe live secret keys, Google API keys, npm tokens, GitLab tokens, Anthropic and OpenAI-style API keys, SendGrid keys, and PyPI tokens. Every staged file is checked, including junk files, large files, and binary files.

Safe example files such as `.env.example`, `abc.env.sample`, `prod.env.template`, and `.env.dist` are allowed by name, and public keys such as `id_rsa.pub` are allowed. Their contents are still checked for real-looking tokens.

Obvious placeholders (for example, values containing `example`, `changeme`, `your_`, or `xxxx`) are ignored so documentation and sample files do not trigger false alarms.

### CHECK: probably unnecessary or worth a second look

The guard asks before continuing.

- **Unnecessary or generated files:** inside `node_modules/`, `bower_components/`, `dist/`, `build/`, `out/`, `coverage/`, `.next/`, `.nuxt/`, `.output/`, `.svelte-kit/`, `.cache/`, `.parcel-cache/`, `.pytest_cache/`, `.mypy_cache/`, `.ruff_cache/`, `__pycache__/`, `.tox/`, `.venv/`, `venv/`, or `target/`; OS metadata such as `.DS_Store`, `Thumbs.db`, and `desktop.ini`; logs, temporary files, backups, editor swap files, `.tsbuildinfo`, and compiled Python files. Their contents are still scanned, so a staged `node_modules/` or log file containing a token becomes a `STOP`.
- **Large files:** anything over 1 MB. They are still scanned for secrets, including very large and binary files. If no secret is found, the file stays a `CHECK` warning so you can review it manually or answer `y` to commit anyway.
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

`--no-verify` skips every check for that commit. If you bypass the guard with `--no-verify`, none of these checks run and you will not get another warning. Do not use it for a real secret.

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
- `.gitignore` - keeps local secrets, generated folders, and logs out of Git

## Limits

- This is a pattern-based warning tool, not a complete secret scanner. It can miss unusual secret formats, encoded or split secrets, encrypted files, and secrets inside compressed archives, and it can occasionally flag harmless text.
- It checks the current commit, not secrets already in Git history.
- Very large files take longer to check, but their contents are still scanned in chunks for high-confidence secret patterns.
- Files already stopped by name (for example, `.env` or private keys) are not content-scanned because the commit is already blocked. Junk and large files are still content-scanned; only high-confidence content patterns cause a `STOP`.
- A hook runs only for the repository where `setup.cmd` was run, and `git commit --no-verify` bypasses it.
