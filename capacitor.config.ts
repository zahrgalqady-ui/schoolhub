import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor configuration for SchoolHub Android and iOS builds.
 * Run `npx cap add android` / `npx cap add ios` on a machine with the
 * corresponding native SDKs (Android Studio / Xcode) after `npm run build`.
 */
const capacitorConfig: CapacitorConfig = {
  appId: 'com.schoolhub.app',
  appName: 'SchoolHub',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    iosScheme: 'https',
  },
  plugins: {
    CapacitorSQLite: {
      iosDatabaseLocation: 'Library/CapacitorDatabase',
      iosIsEncryption: true,
      iosKeychainPrefix: 'schoolhub',
      androidIsEncryption: true,
    },
  },
};

export default capacitorConfig;
