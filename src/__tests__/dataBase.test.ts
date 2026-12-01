import { afterEach, describe, expect, it, vi } from 'vitest';

async function load() {
  vi.resetModules();
  return import('../utils/appBase');
}

describe('data base URL', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('defaults to the app base, so data sits next to the app', async () => {
    vi.stubEnv('VITE_DATA_BASE', '');
    const m = await load();
    expect(m.DATA_BASE).toBe(m.APP_BASE);
    expect(m.dataOriginAndBase().endsWith(m.APP_BASE)).toBe(true);
  });

  it('uses VITE_DATA_BASE as an absolute base with a trailing slash', async () => {
    vi.stubEnv('VITE_DATA_BASE', 'https://pub-abc.r2.dev');
    const m = await load();
    expect(m.DATA_BASE).toBe('https://pub-abc.r2.dev/');
    expect(m.dataOriginAndBase()).toBe('https://pub-abc.r2.dev/');
  });
});
