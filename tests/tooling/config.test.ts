import { describe, expect, it } from 'vitest';
import viteConfig from '../../vite.config';
import playwrightConfig from '../../playwright.config';
import capacitorConfig from '../../capacitor.config';

type VitestSection = {
  include?: string[];
  exclude?: string[];
  setupFiles?: string | string[];
};

type PlaywrightShape = {
  testDir?: string;
  webServer?: { command?: string; reuseExistingServer?: boolean };
};

const vitestSection = (viteConfig as unknown as { test?: VitestSection }).test ?? {};
const playwright = playwrightConfig as unknown as PlaywrightShape;

describe('test runner separation', () => {
  it('keeps web assets separate from archived APKs and defaults to offline identity', () => {
    expect(capacitorConfig.webDir).toBe('dist/web');
    expect((viteConfig as { build?: { outDir?: string } }).build?.outDir).toBe('dist/web');
    const network = process.env.WAKETIME_NETWORK === '1';
    const preview = process.env.WAKETIME_CYCLE_PREVIEW === '1';
    expect(capacitorConfig.appId).toBe(
      `com.personal.waketime.${network ? 'network' : 'offline'}${preview ? (network ? '.syncpreview' : '.cyclepreview') : ''}`,
    );
  });
  it('keeps Vitest out of the Playwright E2E directory', () => {
    expect(vitestSection.exclude ?? []).toContain('tests/e2e/**');
    expect(playwright.testDir).toBe('./tests/e2e');
  });

  it('wires the shared RTL/jest-dom setup file', () => {
    const setupFiles = vitestSection.setupFiles;
    const files = Array.isArray(setupFiles) ? setupFiles : [setupFiles];
    expect(files).toContain('./tests/setup.ts');
  });

  it('builds the current artifact and refuses to reuse an unknown preview server', () => {
    expect(playwright.webServer?.command).toContain('npm run build');
    expect(playwright.webServer?.reuseExistingServer).toBe(false);
  });
});
