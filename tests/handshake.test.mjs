import assert from 'node:assert/strict';
import test from 'node:test';
import { handshakeLabel, isRecentHandshake } from '../src/handshake.ts';

test('el contacto reciente solo incluye los últimos 180 segundos', () => {
  assert.equal(isRecentHandshake(1001, 1000), false);
  assert.equal(isRecentHandshake(1000, 1000), true);
  assert.equal(isRecentHandshake(820, 1000), true);
  assert.equal(isRecentHandshake(819, 1000), false);
  assert.equal(isRecentHandshake(0, 100), false);
});

test('una fecha fuera de rango no interrumpe la lista de clientes', () => {
  const date = new Intl.DateTimeFormat('es-ES', { timeZone: 'UTC' });
  assert.equal(handshakeLabel(8640000000001, date), 'Fecha de contacto no válida');
  assert.equal(handshakeLabel(0, date), 'Sin contacto registrado');
  assert.equal(handshakeLabel(86400, date), 'Último contacto ' + date.format(86400000));
});
