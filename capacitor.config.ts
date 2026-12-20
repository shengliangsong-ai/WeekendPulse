import type {CapacitorConfig} from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.weekendpulse.app',
  appName: 'Weekend Pulse',
  webDir: 'dist',
  server: {
    // Serve the bundled offline web app from the native capacitor:// scheme on iOS.
    // Optional /api/* and /ws/* calls use VITE_API_BASE_URL via src/services/nativeBridge.ts.
    iosScheme: 'capacitor',
    androidScheme: 'https',
    cleartext: false,
  },
  ios: {
    contentInset: 'automatic',
    backgroundColor: '#f8fafc',
    preferredContentMode: 'mobile',
    limitsNavigationsToAppBoundDomains: false,
  },
};

export default config;
