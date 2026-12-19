'use strict';
// merge-gate: posts the `merge-gate` commit status on a PR's head SHA.
// Runs from the default branch only (pull_request_target / issue_comment).
// Never checks out or runs PR code. Spec: eco-w merge-check/design-2026-12-06.md
// Codex review (11 Dec 2026 SGT): the Byte lane passes when Codex's own summary comment names the full
// current head SHA, shows a completed code review and no unresolved P0/P1 finding. Human PASS markers no longer pass it.
const fs = require('fs');
const path = require('path');

const SHA40 = /^[0-9a-f]{40}$/;
// Markers: start at column 0, end at end of line (trailing space/tab/CR only), full 40 lowercase hex SHA.
const H = '([0-9a-f]{40})';
const END = '[ \\t\\r]*$';
const RE = {
  pass: new RegExp('^REVIEW: (PASS) reviewer=([A-Za-z0-9_-]+) sha=' + H + END),
  fail: new RegExp('^REVIEW: (FAIL) reviewer=([A-Za-z0-9_-]+) sha=' + H + '(?: reason=\\S.*)?' + END),
  laneCheck: new RegExp('^LANE-CHECK: PASS lane=([A-Za-z0-9_-]+) sha=' + H + END),
  laneReviewer: new RegExp('^LANE-REVIEWER: PASS lane=([A-Za-z0-9_-]+) sha=' + H + END),
  ownerYes: new RegExp('^OWNER-YES: ["\\u201c].+["\\u201d] \\(.+\\) sha=' + H + END),
};

// Drop fenced code blocks (``` and ~~~, an unclosed fence runs to the end) and HTML comments (hidden text).
function stripHidden(body) {
  const out = [];
  let fence = null;
  for (const line of String(body || '').split('\n')) {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && /^[ \t\r]*$/.test(line.slice(m[0].length))) fence = null;
      continue;
    }
    if (m) { fence = m[1]; continue; }
    out.push(line);
  }
  return out.join('\n').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
}

function globToRe(g) {
  let r = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') { r += '(?:.*/)?'; i += 2; } else { r += '.*'; i += 1; }
    } else if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else r += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + r + '$');
}
const matchAny = (p, globs) => (globs || []).some((g) => globToRe(g).test(p));

// Parse markers from comments in chronological order.
function parseMarkers(comments) {
  const out = [];
  const sorted = [...comments].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  for (const c of sorted) {
    for (const line of stripHidden(c.body).split('\n')) {
      let m;
      if ((m = line.match(RE.pass) || line.match(RE.fail))) out.push({ kind: 'review', verdict: m[1], reviewer: m[2].toLowerCase(), sha: m[3] });
      else if ((m = line.match(RE.laneCheck))) out.push({ kind: 'laneCheck', lane: m[1].toLowerCase(), sha: m[2] });
      else if ((m = line.match(RE.laneReviewer))) out.push({ kind: 'laneReviewer', lane: m[1].toLowerCase(), sha: m[2] });
      else if ((m = line.match(RE.ownerYes))) out.push({ kind: 'ownerYes', sha: m[1] });
    }
  }
  return out;
}

// Codex posts one summary comment (edited in place) as chatgpt-codex-connector[bot] carrying a machine-readable
// `<!-- codex-review-state:v1 {...} -->` line. Only that exact bot login counts; the marker is read from the raw
// body (it is an HTML comment) and never from human comments.
const CODEX_LOGIN = 'chatgpt-codex-connector[bot]';
const CODEX_STATE = /<!-- codex-review-state:v1 (\{.*?\}) -->/;
function codexVerdict(comments, sha) {
  const mine = comments
    .filter((c) => c.user && c.user.login === CODEX_LOGIN)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  let state = null;
  for (const c of mine) {
    const m = String(c.body || '').match(CODEX_STATE);
    if (!m) continue;
    try { state = JSON.parse(m[1]); } catch (e) { state = null; }
  }
  if (!state || !state.code_review) return { kind: 'none' };
  const cr = state.code_review;
  const sr = state.security_review || {};
  if (String(cr.commit_sha || '').toLowerCase() !== sha) return { kind: 'stale' };
  if (cr.status === 'running') return { kind: 'running' };
  if (cr.status !== 'completed') return { kind: 'none' };
  if (cr.has_unresolved_findings === true) return { kind: 'findings' };
  if (String(sr.commit_sha || '').toLowerCase() === sha && sr.has_unresolved_findings === true) return { kind: 'findings' };
  if (cr.has_unresolved_findings === false) return { kind: 'pass' };
  return { kind: 'none' };
}

function chooseLane(paths, truncated, config) {
  if (truncated || paths.length === 0) return null;
  const lanes = config.lanes || {};
  const deny = config.deny || [];
  const shared = config.shared || [];
  if (paths.some((p) => matchAny(p, deny))) return null;
  for (const [name, lane] of Object.entries(lanes)) {
    const allow = lane.allow || [];
    if (allow.length === 0) continue;
    const own = paths.filter((p) => matchAny(p, allow));
    if (own.length === 0) continue; // MANIFEST/CHANGELOG alone is not a lane PR
    if (paths.every((p) => matchAny(p, allow) || matchAny(p, shared))) return name;
  }
  return null;
}

function evaluate({ headSha, headRef, paths, truncated, comments, config }) {
  const sha = String(headSha).toLowerCase();
  const s7 = sha.slice(0, 7);
  if (!SHA40.test(sha)) return { state: 'error', description: 'merge-gate: head SHA unreadable' };
  const markers = parseMarkers(comments).filter((m) => m.sha === sha); // full current head only
  const lane = chooseLane(paths, truncated, config);

  if (lane) {
    const need = [];
    if (!markers.some((m) => m.kind === 'laneCheck' && m.lane === lane)) need.push(`LANE-CHECK lane=${lane}`);
    if (config.lanes[lane].reviewer && !markers.some((m) => m.kind === 'laneReviewer' && m.lane === lane)) need.push(`LANE-REVIEWER lane=${lane}`);
    if (!markers.some((m) => m.kind === 'ownerYes')) need.push('OWNER-YES');
    const fail = markers.filter((m) => m.kind === 'review' && m.verdict === 'FAIL').pop();
    if (fail) return { state: 'failure', lane, description: `${lane} lane: REVIEW: FAIL by ${fail.reviewer} on ${s7}` };
    if (need.length) return { state: 'failure', lane, description: `${lane} lane: needs ${need.join(', ')} for ${s7}` };
    return { state: 'success', lane, description: `${lane} lane: all markers present on ${s7}` };
  }

  const prefix = config.self_prefix || 'byte/';
  const isSelf = String(headRef || '').startsWith(prefix);
  const required = (isSelf ? config.self_reviewer || 'erica' : config.reviewer || 'byte').toLowerCase();
  const reviews = markers.filter((m) => m.kind === 'review');
  const last = reviews.filter((m) => m.reviewer === required).pop();
  const anyFail = reviews.filter((m) => m.verdict === 'FAIL').pop();
  if (anyFail && (!last || reviews.lastIndexOf(anyFail) > reviews.lastIndexOf(last))) {
    return { state: 'failure', lane: 'byte', description: `REVIEW: FAIL by ${anyFail.reviewer} on ${s7}` };
  }
  if (last && last.verdict === 'FAIL') return { state: 'failure', lane: 'byte', description: `REVIEW: FAIL by ${required} on ${s7}` };
  const codex = codexVerdict(comments, sha);
  // The Byte lane passes only on a completed Codex review of the full current head with no open P0/P1 finding.
  // A human REVIEW: PASS no longer passes it and cannot override Codex; a human REVIEW: FAIL still blocks.
  if (codex.kind === 'findings') return { state: 'failure', lane: 'byte', description: `Codex review: open P0/P1 finding on ${s7}` };
  if (codex.kind === 'pass') return { state: 'success', lane: 'byte', description: `Codex review: no open P0/P1 on ${s7}` };
  const wait = codex.kind === 'running' ? ' (Codex review running)' : codex.kind === 'stale' ? ' (Codex review is for an older commit; comment @codex review)' : ' (comment @codex review)';
  return { state: 'failure', lane: 'byte', description: `needs a completed Codex review of ${s7} with no open P0/P1${wait}` };
}

async function run({ github, context, core }) {
  const { owner, repo } = context.repo;
  const number = context.payload.pull_request ? context.payload.pull_request.number : context.payload.issue.number;
  let headSha = null;
  const targetUrl = `${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`;
  const post = (state, description) => github.rest.repos.createCommitStatus({
    owner, repo, sha: headSha, state, context: 'merge-gate', description: description.slice(0, 140), target_url: targetUrl,
  });
  try {
    const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });
    if (pr.state !== 'open') { core.info(`PR #${number} is ${pr.state}; nothing to do`); return; }
    headSha = pr.head.sha;
    const files = await github.paginate(github.rest.pulls.listFiles, { owner, repo, pull_number: number, per_page: 100 });
    const paths = files.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename]));
    const truncated = files.length >= 3000 || pr.changed_files > files.length;
    const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: number, per_page: 100 });
    const cfgPath = path.join(process.env.GITHUB_WORKSPACE || '.', '.github', 'merge-gate.yml');
    const config = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); // JSON is valid YAML
    const result = evaluate({ headSha, headRef: pr.head.ref, paths, truncated, comments, config });
    core.info(`PR #${number} ${headSha} lane=${result.lane} -> ${result.state}: ${result.description}`);
    await post(result.state, result.description);
  } catch (e) {
    core.setFailed(`merge-gate error: ${e.message}`);
    if (headSha) await post('error', `merge-gate error: ${e.message}`);
  }
}

module.exports = { run, evaluate, parseMarkers, chooseLane, globToRe, stripHidden, codexVerdict };
