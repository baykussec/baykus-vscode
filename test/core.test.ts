import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { apiBase, cleanRemote, get, level, lines, safePath, Finding, Dependency, dependencyLine, dependencyMessage, manifestNames } from '../src/core';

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

test('a dependency is found on its own manifest line, by its whole name', () => {
  const at = (text: string, name: string, ecosystem: string) => dependencyLine(text, name, ecosystem);
  assert.equal(at('{\n "lodash-es": "1",\n "lodash": "4"\n}', 'lodash', 'npm'), 2);
  assert.equal(at('<artifactId>log4j-core-test</artifactId>\n<artifactId>log4j-core</artifactId>', 'org.apache.logging.log4j:log4j-core', 'maven'), 1);
  assert.equal(at("implementation 'com.acme:lib:1.0'", 'com.acme:lib', 'maven'), 0);
  assert.equal(at('# django\ndjango-cors==1\nDjango==2.0', 'django', 'pypi'), 2);
  assert.equal(at('ruamel_yaml>=1', 'ruamel.yaml', 'pypi'), 0);
  assert.equal(at('dependencies = [\n  "requests>=2",\n]', 'requests', 'pypi'), 1);
  assert.equal(at('[dependencies]\nserde = "1"', 'serde', 'rust'), 1);
  assert.equal(at('require (\n\tgithub.com/a/b/v2 v2.0.0\n\tgithub.com/a/b v1.0.0\n)', 'github.com/a/b', 'go'), 2);
  assert.equal(at('{"require": {\n "acme/pkg": "^1"\n}}', 'acme/pkg', 'packagist'), 1);
  assert.equal(at('{}', 'missing', 'npm'), undefined);
  assert.deepEqual(manifestNames('maven'), ['pom.xml', 'build.gradle', 'build.gradle.kts']);
  assert.deepEqual(manifestNames('unknown'), []);
});

test('a dependency message names the fix when there is one', () => {
  const d = { packageName: 'a', version: '1', advisory: 'CVE-1', summary: 'bad', fixedVersions: ['2'] } as Dependency;
  assert.equal(dependencyMessage(d), 'a 1: CVE-1, fixed in 2. bad');
  assert.equal(dependencyMessage({ ...d, advisory: '', fixedVersions: [] }), 'a 1: no fix available. bad');
});
