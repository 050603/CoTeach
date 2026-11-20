'use client';

import { useEffect } from 'react';
import { useSettingsStore } from '@openmaic/lib/store/settings';

/**
 * Fetches server-configured providers on mount and merges into settings store.
 * Renders nothing — purely a side-effect component.
 */
export function ServerProvidersInit({ role }: { role?: "teacher" | "student" } = {}) {
  const fetchServerProviders = useSettingsStore((state) => state.fetchServerProviders);

  useEffect(() => {
    fetchServerProviders(role);
  }, [fetchServerProviders, role]);

  return null;
}
