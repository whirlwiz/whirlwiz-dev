'use strict';
// Run: node --test .github/merge-gate/
const test = require('node:test');
const assert = require('node:assert');
const { evaluate } = require('./gate.js');

const SHA = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const config = { reviewer: 'byte', self_prefix: 'byte/', self_reviewer: 'erica', shared: [], deny: ['.github/**', 'AGENTS.md'], lanes: {} };
const state = (o) => `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: o.cr, security_review: o.sr || { commit_sha: null, has_any_findings: null, has_unresolved_findings: null, status: null } })} -->\n\nCodex Review Summary`;
const codex = (cr, login = 'chatgpt-codex-connector[bot]') => ({ user: { login }, created_at: '2026-12-11T00:00:01Z', body: state({ cr }) });
const human = (body) => ({ user: { login: 'whirlwiz' }, created_at: '2026-12-11T00:00:02Z', body });
const run = (comments, headRef = 'byte/x') => evaluate({ headSha: SHA, headRef, paths: ['AGENTS.md'], truncated: false, comments, config });
const done = (extra = {}) => ({ commit_sha: SHA, has_any_findings: false, has_unresolved_findings: false, status: 'completed', ...extra });

test('no comments fails', () => assert.strictEqual(run([]).state, 'failure'));
test('codex completed, no unresolved findings, current head passes', () => assert.strictEqual(run([codex(done())]).state, 'success'));
test('codex unresolved finding fails', () => assert.strictEqual(run([codex(done({ has_any_findings: true, has_unresolved_findings: true }))]).state, 'failure'));
test('codex resolved findings pass', () => assert.strictEqual(run([codex(done({ has_any_findings: true, has_unresolved_findings: false }))]).state, 'success'));
test('codex running fails', () => assert.strictEqual(run([codex(done({ status: 'running', has_unresolved_findings: null }))]).state, 'failure'));
test('codex review of an older commit fails', () => assert.strictEqual(run([codex(done({ commit_sha: OLD }))]).state, 'failure'));
test('codex unresolved security finding on head fails', () => {
  const c = { user: { login: 'chatgpt-codex-connector[bot]' }, created_at: 'x', body: state({ cr: done(), sr: { commit_sha: SHA, has_any_findings: true, has_unresolved_findings: true, status: 'completed' } }) };
  assert.strictEqual(run([c]).state, 'failure');
});
test('a human comment with the codex marker does not count', () => assert.strictEqual(run([codex(done(), 'whirlwiz')]).state, 'failure'));
test('another bot with the codex marker does not count', () => assert.strictEqual(run([codex(done(), 'some-other-bot[bot]')]).state, 'failure'));
test('malformed codex state fails', () => assert.strictEqual(run([{ user: { login: 'chatgpt-codex-connector[bot]' }, created_at: 'x', body: '<!-- codex-review-state:v1 {nope} -->' }]).state, 'failure'));
test('null unresolved flag fails', () => assert.strictEqual(run([codex(done({ has_unresolved_findings: null }))]).state, 'failure'));
test('a human FAIL on the head overrides a codex pass', () => assert.strictEqual(run([codex(done()), human(`REVIEW: FAIL reviewer=erica sha=${SHA} reason=x`)]).state, 'failure'));
test('a human PASS alone no longer passes', () => assert.strictEqual(run([human(`REVIEW: PASS reviewer=erica sha=${SHA}`)]).state, 'failure'));
test('a human PASS does not override open codex findings', () => assert.strictEqual(run([codex(done({ has_unresolved_findings: true })), human(`REVIEW: PASS reviewer=erica sha=${SHA}`)]).state, 'failure'));
test('a human PASS does not stand in for a running or stale codex review', () => {
  assert.strictEqual(run([codex(done({ status: 'running', has_unresolved_findings: null })), human(`REVIEW: PASS reviewer=erica sha=${SHA}`)]).state, 'failure');
  assert.strictEqual(run([codex(done({ commit_sha: OLD })), human(`REVIEW: PASS reviewer=erica sha=${SHA}`)]).state, 'failure');
});
test('codex pass with a human PASS passes', () => assert.strictEqual(run([codex(done()), human(`REVIEW: PASS reviewer=erica sha=${SHA}`)]).state, 'success'));
test('a human FAIL by the required reviewer is cleared by that reviewer\'s later PASS', () => assert.strictEqual(run([codex(done()), human(`REVIEW: FAIL reviewer=erica sha=${SHA}`), { ...human(`REVIEW: PASS reviewer=erica sha=${SHA}`), created_at: '2026-12-11T00:00:03Z' }]).state, 'success'));
test('a content-only lane PR is unchanged by codex', () => {
  const cfg = { ...config, deny: [], lanes: { pics: { allow: ['assets/**'], reviewer: false } } };
  const r = evaluate({ headSha: SHA, headRef: 'x', paths: ['assets/a.png'], truncated: false, comments: [codex(done())], config: cfg });
  assert.strictEqual(r.state, 'failure');
});
