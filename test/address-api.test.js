import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Each node:test file runs in its own process; isolate this server's store.
test('address HTTP endpoints enforce ownership and reject stale shipment confirmation atomically', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gacha-address-api-'));
  process.env.NODE_ENV = 'test';
  process.env.GACHA_DATA_FILE = path.join(dir, 'store.json');
  const { server, store } = await import('../src/server.js');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const owner = store.register({ email: 'address-owner@example.com', password: 'password123', birthDate: '1990-01-01', ageConfirmed: true });
  const other = store.register({ email: 'address-other@example.com', password: 'password123', birthDate: '1990-01-01', ageConfirmed: true });
  const ownerToken = store.login(owner.email, 'password123').token;
  const otherToken = store.login(other.email, 'password123').token;
  const request = async (route, method = 'GET', body, token = ownerToken) => {
    const response = await fetch(base + route, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const address = { name: '<img src=x onerror=alert(1)>', postalCode: '１００ ０００１', prefecture: '東京都', city: '千代田区', line1: '千代田1-1', line2: '101号室', phone: '090-1234-5678' };
  assert.equal((await request('/api/addresses', 'POST', address, '')).status, 401);
  assert.equal((await request('/api/addresses', 'POST', { ...address, userId: other.id })).status, 400);
  for (const invalid of [null, [], { ...address, postalCode: '100\n0001' }, { ...address, city: {} }, { ...address, name: '\n名前' }, { ...address, postalCode: ' '.repeat(33) + '1000001' }, { ...address, line1: 'x'.repeat(201) }, { ...address, line2: '\u0085' }, { ...address, phone: {} }, { ...address, isDefault: 'false' }]) {
    assert.equal((await request('/api/addresses', 'POST', invalid)).status, 400);
  }
  const created = await request('/api/addresses', 'POST', address);
  assert.equal(created.status, 201);
  assert.equal(created.data.address.postalCode, '100-0001');
  const id = created.data.address.id;
  assert.equal((await request(`/api/addresses/${id}`, 'PATCH', { line2: 'hijacked' }, '')).status, 401);
  assert.equal((await request(`/api/addresses/${id}`, 'PATCH', { line2: 'hijacked' }, otherToken)).status, 400);
  assert.deepEqual((await request('/api/addresses', 'GET', undefined, otherToken)).data.addresses, []);
  assert.equal((await request(`/api/addresses/${id}`, 'PATCH', { userId: other.id })).status, 400);
  assert.equal((await request(`/api/addresses/${id}`, 'PATCH', { line2: '202号室' })).status, 200);
  store.addPoints(owner.id, 10000);
  const draw = await store.draw(owner.id, store.state.packs[0].id, 1);
  const userCardIds = [draw.results[0].userCard.id];
  const stale = await request('/api/shipments', 'POST', { userCardIds, addressId: id, confirmedAddress: address });
  assert.equal(stale.status, 400);
  assert.equal(store.state.shipments.length, 0);
  assert.equal(store.state.userCards.find(card => card.id === userCardIds[0]).status, 'unprocessed');
  const confirmed = { ...address, postalCode: '100-0001', line2: '202号室' };
  const shipment = await request('/api/shipments', 'POST', { userCardIds, addressId: id, confirmedAddress: confirmed });
  assert.equal(shipment.status, 201);
  await request(`/api/addresses/${id}`, 'PATCH', { line2: '303号室' });
  const history = await request('/api/shipments');
  assert.equal(history.data.shipments[0].address.line2, '202号室');
  assert.equal((await request('/api/shipments', 'POST', { userCardIds, addressId: id, confirmedAddress: confirmed })).status, 400);
  assert.equal(store.state.shipments.length, 1);
});
