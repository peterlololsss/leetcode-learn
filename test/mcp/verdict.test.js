import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeVerdict, classifyErrorMessage } from '../../dist/lib/upstream.js';

test('submit AC', () => {
  const v = normalizeVerdict({ state: 'SUCCESS', status_code: 10, status_msg: 'Accepted', total_correct: 58, total_testcases: 58, status_runtime: '52 ms', status_memory: '17.4 MB', memory: 17400000, submission_id: '123' });
  assert.deepEqual(v, { status: 'AC', passed: 58, total: 58, failing: null, runtime_ms: 52, memory_mb: 17.4, submission_id: '123', error_class: null, error_text: null });
});

test('submit WA carries the failing case', () => {
  const v = normalizeVerdict({ state: 'SUCCESS', status_code: 11, status_msg: 'Wrong Answer', total_correct: 41, total_testcases: 58, input_formatted: '[1,2]\n3', last_testcase: '[1,2]\n3', expected_output: '[0,1]', code_output: '[]', status_runtime: '40 ms', memory: 17000000 });
  assert.equal(v.status, 'WA');
  assert.equal(v.passed, 41);
  assert.equal(v.total, 58);
  assert.deepEqual(v.failing, { input: '[1,2]\n3', expected: '[0,1]', actual: '[]' });
  assert.equal(v.runtime_ms, 40);
  assert.equal(v.memory_mb, 17);
});

test('TLE, MLE, OLE give the last test case but no output', () => {
  for (const [code, status] of [[14, 'TLE'], [12, 'MLE'], [13, 'OLE']]) {
    const v = normalizeVerdict({ state: 'SUCCESS', status_code: code, total_correct: 30, total_testcases: 58, last_testcase: '[9]', expected_output: '1', status_runtime: 'N/A' });
    assert.equal(v.status, status);
    assert.equal(v.passed, 30);
    assert.deepEqual(v.failing, { input: '[9]', expected: '1', actual: null });
    assert.equal(v.runtime_ms, null);
  }
});

test('RE extracts an error class and text', () => {
  const v = normalizeVerdict({ state: 'SUCCESS', status_code: 15, status_msg: 'Runtime Error', runtime_error: 'IndexError: list index out of range', full_runtime_error: 'IndexError: list index out of range\n    Line 4 in f (Solution.py)', last_testcase: '[]', total_correct: 2, total_testcases: 58 });
  assert.equal(v.status, 'RE');
  assert.equal(v.error_class, 'IndexError');
  assert.match(v.error_text, /Line 4/);
  assert.equal(v.failing.input, '[]');
  const java = normalizeVerdict({ state: 'SUCCESS', status_code: 15, runtime_error: 'java.lang.ArrayIndexOutOfBoundsException: Index 3' });
  assert.equal(java.error_class, 'ArrayIndexOutOfBoundsException');
  const asan = normalizeVerdict({ state: 'SUCCESS', status_code: 15, runtime_error: '==22==ERROR: AddressSanitizer: heap-buffer-overflow on address' });
  assert.equal(asan.error_class, 'heap-buffer-overflow');
});

test('CE', () => {
  const v = normalizeVerdict({ state: 'SUCCESS', status_code: 20, status_msg: 'Compile Error', compile_error: 'Line 3: SyntaxError: invalid syntax', full_compile_error: 'Line 3: SyntaxError: invalid syntax\n  def f(:' });
  assert.equal(v.status, 'CE');
  assert.equal(v.error_class, 'SyntaxError');
  assert.equal(v.passed, null);
  assert.equal(v.failing, null);
});

test('status_msg is used when status_code is missing', () => {
  assert.equal(normalizeVerdict({ state: 'SUCCESS', status_msg: 'Time Limit Exceeded' }).status, 'TLE');
  assert.equal(normalizeVerdict({ state: 'SUCCESS', status_msg: 'Accepted', total_correct: 3, total_testcases: 3 }).status, 'AC');
  const internal = normalizeVerdict({ state: 'SUCCESS', status_code: 16, status_msg: 'Internal Error' });
  assert.equal(internal.status, 'ERROR');
  assert.equal(internal.error_class, 'Internal Error');
});

test('PENDING and STARTED', () => {
  assert.deepEqual(normalizeVerdict({ state: 'PENDING', submission_id: '77' }), { status: 'PENDING', passed: null, total: null, failing: null, runtime_ms: null, memory_mb: null, submission_id: '77', error_class: null, error_text: null });
  assert.equal(normalizeVerdict({ state: 'STARTED' }).status, 'PENDING');
});

test('upstream error payloads become ERROR with a class', () => {
  const a = normalizeVerdict({ error: 'Failed to submit solution', message: 'POST https://x/submit/: not authenticated or blocked (status 403)' });
  assert.equal(a.status, 'ERROR');
  assert.equal(a.error_class, 'upstream');
  assert.equal(classifyErrorMessage('LeetCode session expired'), 'auth');
  assert.equal(classifyErrorMessage('status 403 blocked'), 'upstream');
  const b = normalizeVerdict({ error: 'Failed to run code', message: 'Problem nope not found' });
  assert.equal(b.error_class, 'not_found');
  const c = normalizeVerdict({ error: 'Failed to submit solution', message: 'Polling timed out for https://leetcode.com/submissions/detail/5/check/' });
  assert.equal(c.error_class, 'timeout');
  assert.equal(normalizeVerdict(null).status, 'ERROR');
  assert.equal(classifyErrorMessage('fetch failed'), 'upstream');
});

test('run (interpret) AC: status 10 and correct_answer true', () => {
  const v = normalizeVerdict({ state: 'SUCCESS', status_code: 10, status_msg: 'Accepted', run_success: true, correct_answer: true, code_answer: ['1', '2'], expected_code_answer: ['1', '2'], total_correct: 2, total_testcases: 2, input: '[1]\n[2]', status_runtime: '0 ms', status_memory: '16.9 MB' });
  assert.equal(v.status, 'AC');
  assert.equal(v.passed, 2);
  assert.equal(v.total, 2);
  assert.equal(v.failing, null);
});

test('run (interpret) WA: status 10 but correct_answer false; failing case is split per case', () => {
  const v = normalizeVerdict({ state: 'SUCCESS', status_code: 10, status_msg: 'Accepted', run_success: true, correct_answer: false, code_answer: ['[1,2]', '9'], expected_code_answer: ['[1,2]', '[0,1]'], total_correct: 1, total_testcases: 2, input: '[3,8]\n11\n[4,4]\n8' });
  assert.equal(v.status, 'WA');
  assert.equal(v.passed, 1);
  assert.equal(v.total, 2);
  assert.deepEqual(v.failing, { input: '[4,4]\n8', expected: '[0,1]', actual: '9' });
});

test('run without counts derives them from the answers', () => {
  const v = normalizeVerdict({ state: 'SUCCESS', status_code: 10, code_answer: ['a', 'x', 'c'], expected_code_answer: ['a', 'b', 'c'], input: '1\n2\n3' });
  assert.equal(v.status, 'WA');
  assert.equal(v.passed, 2);
  assert.equal(v.total, 3);
  assert.deepEqual(v.failing, { input: '2', expected: 'b', actual: 'x' });
});

test('submissionDetails (camelCase) shape from get_problem_submission_report', () => {
  const v = normalizeVerdict({ id: 9, statusCode: 11, totalCorrect: 3, totalTestcases: 10, lastTestcase: '[0]', codeOutput: '1', expectedOutput: '2', runtimeDisplay: '10 ms', memoryDisplay: '16 MB', code: 'secret code' });
  assert.equal(v.status, 'WA');
  assert.equal(v.submission_id, 9);
  assert.deepEqual(v.failing, { input: '[0]', expected: '2', actual: '1' });
  assert.ok(!JSON.stringify(v).includes('secret code'));
});
