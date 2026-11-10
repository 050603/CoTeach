import assert from 'node:assert/strict';
import test from 'node:test';
import { completionReviewErrorEvidence, completionReviewErrorSummary } from './completion-review-error-evidence.mjs';
import { runLayoutCases } from './layout-browser.mjs';

test('the real layout aggregation retains the failed selector beneath its context and check record', async () => {
  let failure;
  try {
    await runLayoutCases([{ id: 'desktop-768x576' }], 1, async scenario => {
      throw new Error(`google-chrome/${scenario.id}: layout verification failed`, { cause: new Error('getByRole(button, 展开页面目录): expected visible, received hidden') });
    });
  } catch (error) { failure = error; }
  const evidence = completionReviewErrorEvidence(failure);
  assert.equal(evidence.message, 'Layout worker failed');
  assert.match(evidence.errors[0].message, /desktop-768x576/);
  assert.match(evidence.errors[0].cause.message, /expected visible, received hidden/);
  assert.match(completionReviewErrorSummary(evidence.errors[0].cause), /getByRole/);
});

test('error evidence omits credentials, bodies and arbitrary assertion or request objects', () => {
  const error = new Error('GET https://person:password@example.test/lesson?token=private-token#fragment failed\nAuthorization: Bearer credential-value\nresponse body: {\n"answer":"private-answer"\n}');
  error.actual = { token: 'private-actual' }; error.request = { body: 'private-request' };
  error.cause = new Error('cookie=session-private\npostgresql://admin:database-password@localhost/test?password=other\neyJsecret.payload.signature');
  const output = JSON.stringify(completionReviewErrorEvidence(error));
  for (const secret of ['password@', 'private-token', 'credential-value', 'private-answer', 'private-actual', 'private-request', 'session-private', 'database-password', 'eyJsecret']) assert.ok(!output.includes(secret), secret);
  assert.match(output, /https:\/\/example.test\/lesson/);
  assert.match(output, /redacted body/);
});

test('large or cyclic error trees are bounded and hostile fields cannot break failure recording', () => {
  const root = new AggregateError(Array.from({ length: 50 }, () => new Error('中文\\"\n'.repeat(10000))), 'Aggregate');
  root.cause = root;
  const evidence = completionReviewErrorEvidence(root);
  assert.ok(Buffer.byteLength(JSON.stringify(evidence)) <= 16384);
  assert.equal(evidence.cause.name, 'RepeatedError');
  assert.ok(evidence.errorsOmitted > 0);
  const hostile = Object.create(null, { message: { get() { throw new Error('private getter'); } }, stack: { get() { throw new Error('private stack'); } } });
  assert.doesNotThrow(() => completionReviewErrorEvidence(hostile));
  assert.equal(completionReviewErrorEvidence({ actual: 'not an Error' }).message, '[error message unavailable]');
});
