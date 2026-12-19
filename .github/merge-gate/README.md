# merge-gate

Required status `merge-gate` on the default branch. The Byte lane goes green on a clean Codex review of the current head (see below). Content-only lanes and human `REVIEW: FAIL` use markers in PR conversation comments that name the PR's current full 40-character head SHA. Each marker is its own line, starting at column 0 and ending right after the SHA (or the optional ` reason=...` on a FAIL line); trailing spaces are fine. Quoted, indented, bulleted, backticked, fenced (``` or ~~~), HTML-commented, uppercase-SHA, short-SHA and trailing-text lines do not count:

```
REVIEW: PASS reviewer=byte sha=<40-hex head SHA>      # no longer passes the Byte lane (Codex does); reviewer=erica for byte/ branches
REVIEW: FAIL reviewer=byte sha=<sha> reason=<short>   # a later FAIL on the same SHA overrides a PASS
LANE-CHECK: PASS lane=<lane> sha=<sha>                # content-only lane (allowlist in .github/merge-gate.yml)
LANE-REVIEWER: PASS lane=<lane> sha=<sha>             # only where the lane has an independent reviewer
OWNER-YES: "<his exact words>" (<d Mon>, <h:mm AM/PM> SGT, <chat>) sha=<sha>
```

- Codex review (Byte lane): the gate goes green only when Codex's summary comment (author `chatgpt-codex-connector[bot]`, its `codex-review-state:v1` line) names the full current head SHA with a completed code review and `has_unresolved_findings` false. Open P0/P1 findings turn it red; a stale, running or missing review stays red. A human `REVIEW: PASS` no longer passes the gate and cannot override Codex; a human `REVIEW: FAIL` still blocks. Fix or resolve the finding and comment `@codex review` after each push. Content-only lanes are unchanged. Tests: `node --test .github/merge-gate/gate.test.js`. VERIFIED 11 Dec 2026 (SGT): summary format and bot login read from live Codex reviews on whirlwiz/eco-w #16; gate logic PROPOSED until it merges and posts its first status.
- A new push changes the head SHA, so the gate turns red until Codex has reviewed the new head (lane markers must name it too).
- Content-only lane: every changed path is in one lane's `allow` list (plus `shared` files), none is in `deny`. Anything else is Byte lane.
- The workflow and `.github/merge-gate.yml` are read from the default branch, so a PR can't change its own rules. The config is JSON (valid YAML).
- Limit: every bot uses the one whirlwiz account, so this stops forgotten, early and stale-SHA merges, not deliberate forging. Byte's same-day log check is the backstop.
- Emergency: only the owner switches the ruleset off in Settings → Rules; bots never toggle rulesets.
