export interface BleHeartRateSession {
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

export function isWebBluetoothSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  return Boolean((navigator as NavigatorWithBluetooth).bluetooth?.requestDevice);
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
  const nav = navigator as NavigatorWithBluetooth;
  if (!nav.bluetooth?.requestDevice) {
    throw new Error(
      'Web Bluetooth is unavailable in this browser. Use Chrome/Edge/Android for live BLE straps, or import Apple Watch GPX / log HR & BP check-ins below.'
    );
  }

  // Standard GATT Heart Rate Service (0x180D) and Heart Rate Measurement Characteristic (0x2A37)
  const device = await nav.bluetooth.requestDevice({
    filters: [{services: [0x180d]}],
    optionalServices: [0x180d],
  });

  if (!device.gatt) {
    throw new Error('Selected Bluetooth device does not expose GATT services.');
  }

  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(0x180d);
  const characteristic = await service.getCharacteristic(0x2a37);

  let active = true;

  const handleNotification = (
    ev: Event & {target?: {value?: DataView}}
  ) => {
    if (!active) return;
    const view = ev.target?.value ?? characteristic.value;
    if (!view) return;
    const bpm = parseHeartRateMeasurement(view);
    if (bpm !== null) {
      onBpm(bpm);
    }
  };

  characteristic.addEventListener(
    'characteristicvaluechanged',
    handleNotification
  );
  await characteristic.startNotifications();

  const handleGattDisconnected = () => {
    active = false;
    onDisconnect?.();
  };
  device.addEventListener('gattserverdisconnected', handleGattDisconnected);

  return {
    deviceName: device.name || 'BLE Heart Rate Monitor',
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

export interface BlePowerSession {
  deviceName: string;
  disconnect: () => void;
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
  const nav = navigator as NavigatorWithBluetooth;
  if (!nav.bluetooth?.requestDevice) {
    throw new Error(
      'Web Bluetooth is unavailable in this browser. Use Chrome/Edge/Android for live BLE power meters, or import .FIT files.'
    );
  }

  // Standard GATT Cycling Power Service (0x1818) and Measurement Characteristic (0x2A63)
  const device = await nav.bluetooth.requestDevice({
    filters: [{services: [0x1818]}],
    optionalServices: [0x1818],
  });

  if (!device.gatt) {
    throw new Error('Selected Bluetooth power meter does not expose GATT services.');
  }

  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(0x1818);
  const characteristic = await service.getCharacteristic(0x2a63);

  let active = true;

  const handleNotification = (
    ev: Event & {target?: {value?: DataView}}
  ) => {
    if (!active) return;
    const view = ev.target?.value ?? characteristic.value;
    if (!view) return;
    const watts = parseCyclingPowerMeasurement(view);
    if (watts !== null) {
      onWatts(watts);
    }
  };

  characteristic.addEventListener(
    'characteristicvaluechanged',
    handleNotification
  );
  await characteristic.startNotifications();

  const handleGattDisconnected = () => {
    active = false;
    onDisconnect?.();
  };
  device.addEventListener('gattserverdisconnected', handleGattDisconnected);

  return {
    deviceName: device.name || 'BLE Cycling Power Meter',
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
