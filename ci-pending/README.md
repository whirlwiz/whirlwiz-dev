# ci-pending
Workflow files that belong in `.github/workflows/` but could not be pushed on 4 Dec 2026 (SGT): the bot's GitHub login has no `workflow` scope, and GitHub refuses workflow files without it. `ci.yml` is the finished CI (redaction check, gitleaks, validate). 

To activate CI: the owner runs `gh auth refresh -h github.com -s workflow` once (a one-time code he enters in a browser), then `git mv ci-pending/ci.yml .github/workflows/ci.yml`. Until then run the checks locally (`sh scripts/install-hooks.sh`; hooks run redaction and gitleaks).
