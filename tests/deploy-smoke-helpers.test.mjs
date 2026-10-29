import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redirectsToPath } from './deploy-smoke-helpers.mjs';

test('redirect validation requires the exact same-origin trailing-slash path', () => {
  const origin = 'https://ecosystem-shell.vercel.app';
  assert.equal(redirectsToPath('/pulse/', '/pulse/', origin), true);
  assert.equal(redirectsToPath('/pulse/?source=home', '/pulse/', origin), true);
  assert.equal(redirectsToPath('/pulse/settings', '/pulse/', origin), false);
  assert.equal(redirectsToPath('https://attacker.example/pulse/', '/pulse/', origin), false);
  assert.equal(redirectsToPath('', '/pulse/', origin), false);
});
