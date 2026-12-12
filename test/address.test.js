import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, shipmentLabelCsv } from '../src/store.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gacha-address-'));
  const store = new Store(path.join(dir, 'store.json'));
  const user = store.register({ email: `address-${Date.now()}@example.com`, password: 'password-123', birthDate: '1990-01-01', ageConfirmed: true });
  store.state.userCards.push({ id: 'uc_test', userId: user.id, cardId: 'missing', status: 'unprocessed' });
  return { store, user };
}

test('addresses normalize postal input and PATCH is owner scoped', async () => {
  const { store, user } = setup();
  const address = await store.addAddress(user.id, { name: 'Test User', postalCode: '１２３ － ４５６７', prefecture: 'Tokyo', city: 'Chiyoda', line1: '1-1' });
  assert.equal(address.postalCode, '123-4567');
  await assert.rejects(store.updateAddress('other-user', address.id, { line1: '2-2' }), /address not found/);
  await assert.rejects(store.updateAddress(user.id, address.id, { injected: 'nope' }), /invalid address field/);
  const updated = await store.updateAddress(user.id, address.id, { line1: '2-2' });
  assert.equal(updated.line1, '2-2');
  assert.equal(updated.city, 'Chiyoda');
});

test('shipments retain an immutable address snapshot for labels', async () => {
  const { store, user } = setup();
  const address = await store.addAddress(user.id, { name: 'Shipping User', postalCode: '100-0001', prefecture: 'Tokyo', city: 'Chiyoda', line1: 'Old line' });
  const shipment = await store.createShipment(user.id, ['uc_test'], address.id);
  await store.updateAddress(user.id, address.id, { line1: 'New line' });
  assert.equal(store.listShipments({ userId: user.id })[0].address.line1, 'Old line');
  assert.match(shipmentLabelCsv(store.listShipments({ userId: user.id }), store.state), /Old line/);
  assert.doesNotMatch(shipmentLabelCsv(store.listShipments({ userId: user.id }), store.state), /New line/);
  assert.equal(shipment.addressSnapshot.line1, 'Old line');
});

test('editing an address backfills snapshots for legacy shipments before mutation', async () => {
  const { store, user } = setup();
  const address = await store.addAddress(user.id, { name: 'Legacy User', postalCode: '100-0001', prefecture: 'Tokyo', city: 'Chiyoda', line1: 'Before edit' });
  const shipment = await store.createShipment(user.id, ['uc_test'], address.id);
  delete store.state.shipments.find(item => item.id === shipment.id).addressSnapshot;
  await store.updateAddress(user.id, address.id, { line1: 'After edit' });
  assert.equal(store.listShipments({ userId: user.id })[0].address.line1, 'Before edit');
});

test('legacy malformed postal data can be corrected without rewriting shipment history', async () => {
  const { store, user } = setup();
  const address = await store.addAddress(user.id, { name: 'Legacy User', postalCode: '100-0001', prefecture: 'Tokyo', city: 'Chiyoda', line1: 'Before edit' });
  const shipment = await store.createShipment(user.id, ['uc_test'], address.id);
  const stored = store.state.addresses.find(item => item.id === address.id);
  delete store.state.shipments.find(item => item.id === shipment.id).addressSnapshot;
  stored.postalCode = 'bad-postal';
  const updated = await store.updateAddress(user.id, address.id, { postalCode: '１２３－４５６７' });
  assert.equal(updated.postalCode, '123-4567');
  assert.equal(store.listShipments({ userId: user.id })[0].address.postalCode, 'bad-postal');
});
