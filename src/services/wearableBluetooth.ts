import {getNativeBluetoothLePlugin} from './nativeBridge';

export interface BleHeartRateSession {
  deviceName: string;
  disconnect: () => void;
}

export interface BlePowerSession {
  deviceName: string;
  disconnect: () => void;
}

export interface BleCadenceSession {
  deviceName: string;
  disconnect: () => void;
}

interface BleCharacteristicLike {
  startNotifications: () => Promise<BleCharacteristicLike>;
  stopNotifications?: () => Promise<BleCharacteristicLike>;
  addEventListener: (
    type: string,
    listener: (ev: Event & {target?: {value?: DataView}}) => void
  ) => void;
  value?: DataView;
}

interface BleServiceLike {
  getCharacteristic: (uuid: number | string) => Promise<BleCharacteristicLike>;
}

interface BleGattServerLike {
  connected: boolean;
  connect: () => Promise<BleGattServerLike>;
  disconnect: () => void;
  getPrimaryService: (uuid: number | string) => Promise<BleServiceLike>;
}

interface BleDeviceLike {
  name?: string;
  gatt?: BleGattServerLike;
  addEventListener: (type: string, listener: () => void) => void;
}

interface NavigatorWithBluetooth extends Navigator {
  bluetooth?: {
    requestDevice: (options: {
      filters?: Array<{services: Array<number | string>}>;
      optionalServices?: Array<number | string>;
    }) => Promise<BleDeviceLike>;
  };
}

const SERVICE_HR_UUID = '0000180d-0000-1000-8000-00805f9b34fb';
const CHAR_HR_UUID = '00002a37-0000-1000-8000-00805f9b34fb';
const SERVICE_POWER_UUID = '00001818-0000-1000-8000-00805f9b34fb';
const CHAR_POWER_UUID = '00002a63-0000-1000-8000-00805f9b34fb';
const SERVICE_CSC_UUID = '00001816-0000-1000-8000-00805f9b34fb';
const CHAR_CSC_UUID = '00002a5b-0000-1000-8000-00805f9b34fb';

export function isWebBluetoothSupported(): boolean {
  if (getNativeBluetoothLePlugin()) return true;
  if (typeof navigator === 'undefined') return false;
  return Boolean((navigator as NavigatorWithBluetooth).bluetooth?.requestDevice);
}

async function connectNativeOrWebGatt(opts: {
  serviceNum: number;
  charNum: number;
  serviceUuid: string;
  charUuid: string;
  fallbackName: string;
  unavailableMessage: string;
  onData: (view: DataView) => void;
  onDisconnect?: () => void;
}): Promise<{deviceName: string; disconnect: () => void}> {
  // 1) Native Capacitor CoreBluetooth path (iOS/Android when plugin is installed)
  const nativeBle = getNativeBluetoothLePlugin();
  if (nativeBle) {
    await nativeBle.initialize({androidNeverForLocation: true});
    const device = await nativeBle.requestDevice({
      services: [opts.serviceUuid],
      optionalServices: [opts.serviceUuid],
    });
    let active = true;
    await nativeBle.connect({deviceId: device.deviceId}, () => {
      active = false;
      opts.onDisconnect?.();
    });
    await nativeBle.startNotifications(
      {
        deviceId: device.deviceId,
        service: opts.serviceUuid,
        characteristic: opts.charUuid,
      },
      (view) => {
        if (!active) return;
        opts.onData(view);
      }
    );
    return {
      deviceName: device.name || opts.fallbackName,
      disconnect: () => {
        active = false;
        void nativeBle
          .stopNotifications({
            deviceId: device.deviceId,
            service: opts.serviceUuid,
            characteristic: opts.charUuid,
          })
          .catch(() => undefined);
        void nativeBle.disconnect({deviceId: device.deviceId}).catch(() => undefined);
      },
    };
  }

  // 2) Standard Web Bluetooth path (Chrome/Edge/Android)
  const nav = navigator as NavigatorWithBluetooth;
  if (!nav.bluetooth?.requestDevice) {
    throw new Error(opts.unavailableMessage);
  }

  const device = await nav.bluetooth.requestDevice({
    filters: [{services: [opts.serviceNum]}],
    optionalServices: [opts.serviceNum],
  });

  if (!device.gatt) {
    throw new Error(`Selected ${opts.fallbackName} does not expose GATT services.`);
  }

  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(opts.serviceNum);
  const characteristic = await service.getCharacteristic(opts.charNum);

  let active = true;
  const handleNotification = (ev: Event & {target?: {value?: DataView}}) => {
    if (!active) return;
    const view = ev.target?.value ?? characteristic.value;
    if (!view) return;
    opts.onData(view);
  };

  characteristic.addEventListener('characteristicvaluechanged', handleNotification);
  await characteristic.startNotifications();

  device.addEventListener('gattserverdisconnected', () => {
    active = false;
    opts.onDisconnect?.();
  });

  return {
    deviceName: device.name || opts.fallbackName,
    disconnect: () => {
      active = false;
      try {
        void characteristic.stopNotifications?.();
      } catch {
        // Ignore cleanup errors
      }
      try {
        if (device.gatt?.connected) {
          device.gatt.disconnect();
        }
      } catch {
        // Ignore disconnect errors
      }
    },
  };
}

export function parseHeartRateMeasurement(value: DataView): number | null {
  if (value.byteLength < 2) return null;
  const flags = value.getUint8(0);
  const isUint16 = (flags & 0x01) !== 0;
  const bpm = isUint16
    ? value.byteLength >= 3
      ? value.getUint16(1, true)
      : value.getUint8(1)
    : value.getUint8(1);
  if (!Number.isFinite(bpm) || bpm < 30 || bpm > 240) return null;
  return Math.round(bpm);
}

export async function connectBleHeartRateMonitor(
  onBpm: (bpm: number) => void,
  onDisconnect?: () => void
): Promise<BleHeartRateSession> {
  return connectNativeOrWebGatt({
    serviceNum: 0x180d,
    charNum: 0x2a37,
    serviceUuid: SERVICE_HR_UUID,
    charUuid: CHAR_HR_UUID,
    fallbackName: 'BLE Heart Rate Monitor',
    unavailableMessage:
      'Bluetooth is unavailable in this browser. Use Chrome/Edge/Android or the native iOS app with @capacitor-community/bluetooth-le.',
    onData: (view) => {
      const bpm = parseHeartRateMeasurement(view);
      if (bpm !== null) onBpm(bpm);
    },
    onDisconnect,
  });
}

/**
 * Parses standard GATT Cycling Power Measurement (0x2A63):
 * bytes 0..1: uint16le flags
 * bytes 2..3: sint16le instantaneous power in Watts
 */
export function parseCyclingPowerMeasurement(value: DataView): number | null {
  if (value.byteLength < 4) return null;
  const watts = value.getInt16(2, true);
  if (!Number.isFinite(watts) || watts < 0 || watts > 2500) return null;
  return Math.round(watts);
}

export async function connectBlePowerMeter(
  onWatts: (watts: number) => void,
  onDisconnect?: () => void
): Promise<BlePowerSession> {
  return connectNativeOrWebGatt({
    serviceNum: 0x1818,
    charNum: 0x2a63,
    serviceUuid: SERVICE_POWER_UUID,
    charUuid: CHAR_POWER_UUID,
    fallbackName: 'BLE Cycling Power Meter',
    unavailableMessage:
      'Bluetooth is unavailable in this browser. Use Chrome/Edge/Android, the native iOS app, or import .FIT files.',
    onData: (view) => {
      const watts = parseCyclingPowerMeasurement(view);
      if (watts !== null) onWatts(watts);
    },
    onDisconnect,
  });
}

export interface CscSampleState {
  lastCrankRevs?: number;
  lastCrankEventTime?: number; // 1/1024 sec ticks (uint16)
}

/**
 * Parses standard GATT Cycling Speed & Cadence Measurement (0x2A5B)
 * extracting crank RPM from cumulative crank revolutions & 1/1024s event time deltas.
 */
export function parseCscCadenceRpm(
  value: DataView,
  prevState: CscSampleState
): {rpm: number | null; nextState: CscSampleState} {
  if (value.byteLength < 1) return {rpm: null, nextState: prevState};
  const flags = value.getUint8(0);
  const hasWheel = (flags & 0x01) !== 0;
  const hasCrank = (flags & 0x02) !== 0;
  let offset = 1;
  if (hasWheel) {
    offset += 6; // uint32 wheel revs + uint16 last wheel event time
  }
  if (!hasCrank || value.byteLength < offset + 4) {
    return {rpm: null, nextState: prevState};
  }
  const crankRevs = value.getUint16(offset, true);
  const crankTime = value.getUint16(offset + 2, true);
  const nextState: CscSampleState = {
    lastCrankRevs: crankRevs,
    lastCrankEventTime: crankTime,
  };

  if (prevState.lastCrankRevs === undefined || prevState.lastCrankEventTime === undefined) {
    return {rpm: null, nextState};
  }
  const revDiff = (crankRevs - prevState.lastCrankRevs + 65536) % 65536;
  const timeDiffTicks = (crankTime - prevState.lastCrankEventTime + 65536) % 65536;
  if (revDiff === 0) {
    return {rpm: 0, nextState};
  }
  if (timeDiffTicks === 0) {
    return {rpm: null, nextState};
  }
  const dtSec = timeDiffTicks / 1024;
  const rpm = (revDiff / dtSec) * 60;
  if (!Number.isFinite(rpm) || rpm < 0 || rpm > 220) {
    return {rpm: null, nextState};
  }
  return {rpm: Math.round(rpm), nextState};
}

export async function connectBleCadenceSensor(
  onRpm: (rpm: number) => void,
  onDisconnect?: () => void
): Promise<BleCadenceSession> {
  let cscState: CscSampleState = {};
  return connectNativeOrWebGatt({
    serviceNum: 0x1816,
    charNum: 0x2a5b,
    serviceUuid: SERVICE_CSC_UUID,
    charUuid: CHAR_CSC_UUID,
    fallbackName: 'BLE Cadence Sensor',
    unavailableMessage:
      'Bluetooth is unavailable in this browser. Use Chrome/Edge/Android, the native iOS app, or import .FIT files.',
    onData: (view) => {
      const parsed = parseCscCadenceRpm(view, cscState);
      cscState = parsed.nextState;
      if (parsed.rpm !== null) onRpm(parsed.rpm);
    },
    onDisconnect,
  });
}
