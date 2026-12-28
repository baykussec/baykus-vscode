import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { apiBase, cleanRemote, get, level, lines, safePath, Finding } from '../src/core';

const finding = (startLine: number | null, endLine: number | null) => ({ startLine, endLine }) as Finding;

test('a server address becomes the API base only when the token is safe there', () => {
  assert.equal(apiBase('https://baykus.example.test/'), 'https://baykus.example.test/api/v1');
  assert.equal(apiBase('https://baykus.example.test/api/v1'), 'https://baykus.example.test/api/v1');
  assert.equal(apiBase('http://localhost:8080'), 'http://localhost:8080/api/v1');
  for (const bad of ['http://baykus.example.test', 'https://u:p@baykus.example.test', 'baykus', '']) {
    assert.equal(apiBase(bad), undefined);
  }
});

test('credentials in a remote are never sent', () => {
  assert.equal(cleanRemote('https://user:secret@github.com/acme/shop.git?x=1'), 'https://github.com/acme/shop.git');
  assert.equal(cleanRemote('git@github.com:acme/shop.git'), 'git@github.com:acme/shop.git');
});

test('a finding path cannot leave the repository', () => {
  assert.deepEqual(safePath('./src/app.js'), ['src', 'app.js']);
  for (const bad of ['../secret', 'a/../../b', '/etc/passwd', 'C:\\x', '']) assert.equal(safePath(bad), undefined);
});

test('lines and severities', () => {
  assert.deepEqual(lines(finding(3, 5)), [2, 4]);
  assert.deepEqual(lines(finding(null, null)), [0, 0]);
  assert.deepEqual(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map(level), ['error', 'error', 'warning', 'info']);
});

test('the request carries the token, refuses redirects and explains failures', async () => {
  let init: RequestInit | undefined;
  const answer = (status: number, body = '{}') =>
    (async (_url: unknown, options?: RequestInit) => {
      init = options;
      return new Response(body, { status });
    }) as typeof fetch;

  await get('https://b.test/api/v1', 'bpat_x', '/plugin/v1/session', answer(200));
  assert.equal((init!.headers as Record<string, string>).Authorization, 'Bearer bpat_x');
  assert.equal(init!.redirect, 'error');
  await assert.rejects(get('https://b.test', 't', '/x', answer(401)), /sign in again/);
  await assert.rejects(get('https://b.test', 't', '/x', answer(404)), /not in Baykus/);
  await assert.rejects(get('https://b.test', 't', '/x', answer(200, '<html>')), /did not answer/);
});
