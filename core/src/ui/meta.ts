'use client';

import { useEffect, useState } from 'react';
import type { Api } from '../api-client';
import type { ApiMeta } from '../models';
import { useSession } from './session';

// /meta is public, and public routes share a small per-address rate limit with
// sign-in, so it is fetched at most once per api client and shared by every screen.
const cache = new WeakMap<Api, Promise<ApiMeta>>();

/** Server info (version, minimum app versions, sandbox), fetched once per api client. */
export function loadApiMeta(api: Api): Promise<ApiMeta> {
  let p = cache.get(api);
  if (!p) {
    p = api.meta();
    cache.set(api, p);
    // A failed fetch (offline, server down) is tried again next time it's asked for.
    p.catch(() => {
      if (cache.get(api) === p) cache.delete(api);
    });
  }
  return p;
}

/** Server info, or null while it loads (or if it couldn't be fetched). */
export function useApiMeta(): ApiMeta | null {
  const { api } = useSession();
  const [meta, setMeta] = useState<ApiMeta | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadApiMeta(api)
      .then((m) => !cancelled && setMeta(m))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api]);
  return meta;
}
