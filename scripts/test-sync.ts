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
import {
  computeMediaFingerprints,
  computePointsHash,
  computeRecapFingerprint,
  computeSettingsHash,
  computeTripConflictDiffs,
  computeTripDeltaPlan,
  computeTripMetaHash,
  isTripSynced,
  type SettingsSyncPayload,
  type TripSyncSnapshot,
} from '../src/services/syncSettingsBundle';
import {generateTripUuid, isUuidV4} from '../src/services/tripId';
import type {GpsPointRecord, TrackingSession} from '../src/types/tracking';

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

  // 6. RFC 4122 v4 UUID generation for new trips
  const uuid1 = generateTripUuid();
  const uuid2 = generateTripUuid();
  assert.equal(isUuidV4(uuid1), true, 'Generated trip ID must be a valid UUID v4');
  assert.equal(isUuidV4(uuid2), true, 'Generated trip ID must be a valid UUID v4');
  assert.notEqual(uuid1, uuid2, 'Generated trip UUIDs must be unique');

  // 7. Content-aware smart delta sync planning
  const tripA = {
    id: uuid1,
    title: 'Morning Ride',
    status: 'COMPLETED',
    startTime: 1000,
    pausedTotalMs: 0,
    lastUpdated: 2000,
    totalDurationSec: 600,
    totalDistanceM: 3200,
    averageSpeedMps: 5.3,
    maximumSpeedMps: 9.1,
    elevationGainM: 120,
    elevationLossM: 118,
    currentElevationM: 50,
    elevationSource: 'gps-altitude',
    startCoordinates: {latitude: 37.8, longitude: -122.4},
    endCoordinates: {latitude: 37.81, longitude: -122.41},
    schemaVersion: 3,
  } as TrackingSession;
  const ptsA: GpsPointRecord[] = [
    {
      id: 'pt-1',
      trackingId: uuid1,
      timestamp: 1000,
      latitude: 37.8,
      longitude: -122.4,
      altitude: 40,
      accuracy: 5,
      altitudeAccuracy: null,
      speed: 4,
      heading: 0,
      elevationSource: 'gps-altitude',
    },
  ];
  const metaHashA = await computeTripMetaHash(tripA);
  const metaHashResaved = await computeTripMetaHash({...tripA, lastUpdated: 999999});
  assert.equal(metaHashA, metaHashResaved, 'Timestamp-only bump must produce identical metaHash');

  const metaHashRenamed = await computeTripMetaHash({...tripA, title: 'Sunday Ride'});
  assert.notEqual(metaHashA, metaHashRenamed, 'Title edit must change metaHash');

  const pointsHashA = await computePointsHash(ptsA);
  const pointsHashEdited = await computePointsHash([{...ptsA[0], latitude: 37.805}]);
  assert.notEqual(pointsHashA, pointsHashEdited, 'GPS coordinate change must change pointsHash');

  const mediaA = computeMediaFingerprints([
    {id: 'm1', timestamp: 1100, mediaType: 'photo', mimeType: 'image/jpeg', size: 12345},
  ]);
  const recapA = computeRecapFingerprint({size: 50000, mimeType: 'video/mp4', createdAt: 't1', durationSec: 12});

  const baseState = {
    metaHash: metaHashA,
    pointsCount: ptsA.length,
    pointsHash: pointsHashA,
    mediaFingerprints: mediaA,
    recapFingerprint: recapA,
  };
  const prevSnap: TripSyncSnapshot = {...baseState, syncedAt: 5000};

  // Never synced -> full
  assert.equal(computeTripDeltaPlan(baseState, null).mode, 'full');
  // Force full -> full
  assert.equal(computeTripDeltaPlan(baseState, prevSnap, {forceFull: true}).mode, 'full');
  // Zero changes (even with bumped lastUpdated) -> skip!
  assert.equal(
    computeTripDeltaPlan({...baseState, metaHash: metaHashResaved}, prevSnap).mode,
    'skip'
  );
  // Metadata-only edit -> delta with ONLY includeMeta
  const metaOnlyPlan = computeTripDeltaPlan({...baseState, metaHash: metaHashRenamed}, prevSnap);
  assert.deepEqual(metaOnlyPlan, {
    mode: 'delta',
    includeMeta: true,
    includePoints: false,
    changedMediaIds: [],
    removedMediaIds: [],
    includeRecap: false,
    removedRecap: false,
  });
  // Added 1 new photo -> delta with ONLY that new media ID
  const mediaPlusOne = computeMediaFingerprints([
    {id: 'm1', timestamp: 1100, mediaType: 'photo', mimeType: 'image/jpeg', size: 12345},
    {id: 'm2', timestamp: 1200, mediaType: 'photo', mimeType: 'image/jpeg', size: 9999},
  ]);
  const addMediaPlan = computeTripDeltaPlan({...baseState, mediaFingerprints: mediaPlusOne}, prevSnap);
  assert.deepEqual(addMediaPlan, {
    mode: 'delta',
    includeMeta: false,
    includePoints: false,
    changedMediaIds: ['m2'],
    removedMediaIds: [],
    includeRecap: false,
    removedRecap: false,
  });
  // Deleting photo -> delta with removedMediaIds
  const deleteMediaPlan = computeTripDeltaPlan({...baseState, mediaFingerprints: {}}, prevSnap);
  assert.deepEqual(deleteMediaPlan.removedMediaIds, ['m1']);
  // Publishing a clip to YouTube -> delta with ONLY that clip ID
  const mediaPublishedYt = computeMediaFingerprints([
    {
      id: 'm1',
      timestamp: 1100,
      mediaType: 'photo',
      mimeType: 'image/jpeg',
      size: 12345,
      youtubeVideoId: 'dQw4w9WgXcQ',
      youtubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      youtubeTitle: 'Trail Clip',
    },
  ]);
  const ytPlan = computeTripDeltaPlan({...baseState, mediaFingerprints: mediaPublishedYt}, prevSnap);
  assert.deepEqual(ytPlan, {
    mode: 'delta',
    includeMeta: false,
    includePoints: false,
    changedMediaIds: ['m1'],
    removedMediaIds: [],
    includeRecap: false,
    removedRecap: false,
  });
  // Recap updated -> delta with ONLY includeRecap
  const recapPlan = computeTripDeltaPlan(
    {...baseState, recapFingerprint: '77777:video/mp4:t2:15'},
    prevSnap
  );
  assert.deepEqual(recapPlan, {
    mode: 'delta',
    includeMeta: false,
    includePoints: false,
    changedMediaIds: [],
    removedMediaIds: [],
    includeRecap: true,
    removedRecap: false,
  });

  // 8. Settings delta hash ignores exportedAt and detects content changes
  const baseSettings: SettingsSyncPayload = {
    version: 2,
    exportedAt: '2026-12-27T10:00:00.000Z',
    preferences: null,
    goals: {weeklyDistanceKm: 40},
    gear: [],
    privacyZones: [],
    segments: [],
    crew: [],
    uiPrefs: {
      autoDimSec: '30',
      dimGpsAlert: '1',
      cameraGrid: '1',
      autoStartCountdown: '3',
    },
  };
  const settingsHash1 = await computeSettingsHash(baseSettings);
  const settingsHashLater = await computeSettingsHash({
    ...baseSettings,
    exportedAt: '2026-12-28T15:30:00.000Z',
  });
  assert.equal(
    settingsHash1,
    settingsHashLater,
    'computeSettingsHash must ignore exportedAt timestamp'
  );
  const settingsHashChanged = await computeSettingsHash({
    ...baseSettings,
    goals: {weeklyDistanceKm: 50},
  });
  assert.notEqual(
    settingsHash1,
    settingsHashChanged,
    'computeSettingsHash must change when goals/preferences change'
  );

  // 9. Conflict field diff reports only fields that differ between devices
  const conflictDiffs = computeTripConflictDiffs(
    {...tripA, title: 'Morning Ride', notes: 'Foggy start', lastUpdated: 2000},
    {...tripA, title: 'Coastal Ride', notes: 'Sunny finish', lastUpdated: 4000}
  );
  assert.deepEqual(
    conflictDiffs.map((d) => d.label),
    ['Title', 'Notes', 'Last edited'],
    'computeTripConflictDiffs must return only differing fields'
  );
  assert.equal(conflictDiffs[0].localValue, 'Morning Ride');
  assert.equal(conflictDiffs[0].incomingValue, 'Coastal Ride');

  console.log('All sync & crypto checks passed.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
