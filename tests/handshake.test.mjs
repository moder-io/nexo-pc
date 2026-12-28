import assert from 'node:assert/strict';
import test from 'node:test';
import { isRecentHandshake } from '../src/handshake.ts';

test('el contacto reciente solo incluye los últimos 180 segundos', () => {
  assert.equal(isRecentHandshake(1001, 1000), false);
  assert.equal(isRecentHandshake(1000, 1000), true);
  assert.equal(isRecentHandshake(820, 1000), true);
  assert.equal(isRecentHandshake(819, 1000), false);
  assert.equal(isRecentHandshake(0, 100), false);
});
