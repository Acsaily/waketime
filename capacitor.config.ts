import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.personal.waketime.offline',
  appName: '清醒时光单机版',
  webDir: 'dist',
  plugins: {
    SystemBars: { insetsHandling: 'native' },
  },
};

export default config;
