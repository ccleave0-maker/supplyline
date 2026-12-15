import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/lib/env';
import { supabaseStorageProvider } from '../src/integrations/storage';

// No network: fetch is replaced. env() is cached, so its Supabase settings are set on the cached copy.
describe('Supabase storage: remove', () => {
  const saved = { url: env().SUPABASE_URL, key: env().SUPABASE_SERVICE_ROLE_KEY };
  afterEach(() => {
    vi.unstubAllGlobals();
    env().SUPABASE_URL = saved.url;
    env().SUPABASE_SERVICE_ROLE_KEY = saved.key;
  });
  const stub = (status: number, body: string) => {
    env().SUPABASE_URL = 'https://supabase.invalid';
    env().SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_test';
    const fetch = vi.fn(async () => new Response(body, { status }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };

  it('resolves when Supabase deletes the object (or it was already gone)', async () => {
    const fetch = stub(200, '[{"name":"org/file.pdf"}]');
    await expect(supabaseStorageProvider.remove('org/file.pdf')).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
    stub(200, '[]');
    await expect(supabaseStorageProvider.remove('org/missing.pdf')).resolves.toBeUndefined();
  });

  it('throws when Supabase refuses, so callers can count the failure', async () => {
    stub(403, '{"error":"Unauthorized"}');
    await expect(supabaseStorageProvider.remove('org/file.pdf')).rejects.toThrow(/Supabase delete failed \(403\)/);
    stub(503, 'unavailable');
    await expect(supabaseStorageProvider.remove('org/file.pdf')).rejects.toThrow(/503/);
  });
});
