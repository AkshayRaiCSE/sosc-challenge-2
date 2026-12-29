## 1) The tool  and model used:

OpenCode

DeepSeek V4.1 Flash 1214 (free)

https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214

## 2) The prompt which helped me the most:

a)The first prompt describing the plan, and how the beginner faces the issue

> prompt-"I'm a beginner
>
> My problem is when I commit, I'm not fully sure if im commiting the right files, or if there is any extra files or secrets included too.
>
> I want a small tool that warns me about such files before I commit.
>
> It should warn me about the extra files im commiting as mistake, such as leaking the secret or including unnecessary files.
>
> It must work on Windows and be simple enough for me to explain."

The reason why it helped was because it was properly detailed and conveyed what i wanted.

## 3) When the ai was wrong:

It said that after extracting zip file our tool works on it, which is plain wrong since there is no git folder, hence its not a repo.

> response-"Yes, you’re right — that README line is wrong.
>
> A GitHub Download ZIP contains only the project files. It does not include the hidden .git folder, so after extracting it:
>
> - it is just a normal folder, not a Git repository;
>
> - there is no commit history or origin remote;
>
> - setup.cmd would fail because git config --local needs a .git folder."

i found it out by reading the README it offered.

fixed it by updating the readme

## 4) Important Decision i made:

Warning when something is a large file instead of passing it as junk such that if there is keys inside the junk files can be checked before commit, and the no verify.

> prompt-"i mean if the file is too large, we can raise an issue saying "file is too large , check manually or let it commit" so that way we can warn the user and still commit it anyways if the user wishes. also i tried abc.env in dummy repo, it passed"

> response-"a)Recognize any file whose name contains an .env segment or ends with .env, for example:
>
> - .env
>
> - .env.local
>
> - abc.env
>
> - prod.env
>
> - prod.env.local
>
> - .env.production
>
> b)Large files: warn and allow, but scan them in chunks
>
> Your preferred behaviour is better for usability:
>
> - large files stay CHECK — the user sees a warning and can answer y to commit anyway;
>
> - simply being large should not hard-stop the commit.
>
> But if we skip scanning large files, a secret inside a 3 MB file could be committed by answering y. To avoid that, we should stream-scan large files in chunks instead of skipping them."

The reason why i made these decisions is because when we name env file such as prod.env, it bypasses the security check as it was only limited to .env, .env.local, etc. and instead of complex half working tool, if we could just warn the user with appropriate message when the file is too large, so it wont hard stop the commit but scan instead, cause it will be frustrating to deal with multiple stop sequences just over a huge file, especially when one is a beginner. So, keeping it check and letting the user deal with it is much more feasible.
