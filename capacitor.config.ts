import type { CapacitorConfig } from '@capacitor/cli';

const network = process.env.WAKETIME_NETWORK === '1';
const preview = process.env.WAKETIME_CYCLE_PREVIEW === '1';
const config: CapacitorConfig = {
  appId: `com.personal.waketime.${network ? 'network' : 'offline'}${preview ? (network ? '.syncpreview' : '.cyclepreview') : ''}`,
  appName: network ? '清醒时光联网版' : '清醒时光单机版',
  webDir: 'dist/web',
  server: { cleartext: false },
  // Capacitor debug logging otherwise includes bridge request bodies and bearer tokens.
  ...(network ? { loggingBehavior: 'none' as const } : {}),
};

export default config;
