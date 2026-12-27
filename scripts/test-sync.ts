import assert from 'node:assert/strict';
import {
  decryptTransferBlob,
  encryptBlobForTransfer,
  generateRandomTokenHex,
  generateTransferKeyBase64Url,
  isEncryptedPayloadBytes,
  parseSyncLinkInput,
  sha256Hex,
} from '../src/services/syncCrypto';
import {isTripSynced} from '../src/services/syncSettingsBundle';
import type {TrackingSession} from '../src/types/tracking';

async function run() {
  // 1. Key/token generation & SHA-256 hex format
  const key = generateTransferKeyBase64Url();
  const wrongKey = generateTransferKeyBase64Url();
  assert.notEqual(key, wrongKey, 'Keys must be unique');
  const token = generateRandomTokenHex(16);
  assert.match(token, /^[a-f0-9]{32}$/, 'Token must be 32 hex chars');
  const hash = await sha256Hex(token);
  assert.match(hash, /^[a-f0-9]{64}$/, 'SHA-256 hash must be 64 hex chars');

  // 2. WPENC1 AES-256-GCM round-trip encryption / decryption
  const payloadText = 'weekend-pulse-sync-roundtrip-test';
  const plainBlob = new Blob([payloadText], {type: 'application/zip'});
  const encBlob = await encryptBlobForTransfer(plainBlob, key);
  const encBytes = new Uint8Array(await encBlob.arrayBuffer());
  assert.equal(isEncryptedPayloadBytes(encBytes), true, 'Envelope must carry WPENC1 magic header');

  const decBlob = await decryptTransferBlob(encBlob, key);
  assert.equal(await decBlob.text(), payloadText, 'Decrypted text must match original');

  // 3. Wrong-key and tampered-ciphertext rejection
  await assert.rejects(() => decryptTransferBlob(encBlob, wrongKey), /Unable to decrypt/);
  const tampered = new Uint8Array(encBytes);
  tampered[tampered.length - 1] ^= 0xff;
  await assert.rejects(
    () => decryptTransferBlob(new Blob([tampered]), key),
    /Unable to decrypt/
  );

  // 4. parseSyncLinkInput validation
  const pairLink = parseSyncLinkInput(
    `https://weekend-pulse.ai.studio/?pair=0123456789abcdef#k=${encodeURIComponent(key)}&u=${token}`
  );
  assert.deepEqual(pairLink, {
    kind: 'pair',
    id: '0123456789abcdef',
    key,
    uploadToken: token,
    pickupToken: null,
  });

  const missingTokenPair = parseSyncLinkInput(
    `https://weekend-pulse.ai.studio/?pair=0123456789abcdef#k=${encodeURIComponent(key)}`
  );
  assert.equal(missingTokenPair, null, 'Pairing link without upload token must be rejected');

  const sendLink = parseSyncLinkInput(
    `https://weekend-pulse.ai.studio/?sync=482910#k=${encodeURIComponent(key)}&p=${token}`
  );
  assert.deepEqual(sendLink, {
    kind: 'send',
    id: '482910',
    key,
    uploadToken: null,
    pickupToken: token,
  });

  const legacyCode = parseSyncLinkInput('123456');
  assert.deepEqual(legacyCode, {
    kind: 'send',
    id: '123456',
    key: null,
    uploadToken: null,
    pickupToken: null,
  });

  assert.equal(parseSyncLinkInput('not-a-sync-link'), null);

  // 5. isTripSynced edit-detection check (with 2s clock skew tolerance)
  const baseTrip = {id: 'trip-1', lastUpdated: 100_000} as TrackingSession;
  assert.equal(isTripSynced(baseTrip, {}), false, 'Never-synced trip must be unsynced');
  assert.equal(isTripSynced(baseTrip, {'trip-1': 100_000}), true, 'Matching timestamp is synced');
  assert.equal(isTripSynced(baseTrip, {'trip-1': 99_000}), true, 'Within 2s tolerance is synced');
  assert.equal(isTripSynced(baseTrip, {'trip-1': 97_000}), false, 'Edited after sync is unsynced');

  console.log('All sync & crypto checks passed.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
