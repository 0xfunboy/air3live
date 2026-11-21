import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, stat, symlink } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { createCaptureProfileRoot } from '../src/capture-profile.mjs';

test('managed profile roots are unique, private and scoped to the broadcaster', {skip: process.platform !== 'linux'}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'air3-profile-test-'));
  t.after(() => rm(home, {recursive: true, force: true}));
  const [first, second] = await Promise.all([createCaptureProfileRoot(home), createCaptureProfileRoot(home)]);
  assert.notEqual(first, second);
  assert.match(relative(home, first), new RegExp('^\\.cache/air3live/capture-tmp/[0-9a-f-]{36}/' + process.pid + '-[a-zA-Z0-9]{6}$'));
  assert.equal((await stat(first)).mode & 0o777, 0o700);
});

test('managed profiles reject a redirected capture root', {skip: process.platform !== 'linux'}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'air3-profile-test-'));
  t.after(() => rm(home, {recursive: true, force: true}));
  const cache = join(home, '.cache', 'air3live');
  await mkdir(cache, {recursive: true, mode: 0o700});
  await symlink(home, join(cache, 'capture-tmp'));
  await assert.rejects(createCaptureProfileRoot(home), /private and owned/);
});
