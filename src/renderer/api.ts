/** window.sareea, as exposed by the preload script. In the test flavour `?mock` replaces it with made-up data, so the page also runs in a plain browser. */
import type { SareeaApi } from '../app/api.ts';
import { createMockApi } from './mock.ts';

declare global {
  interface Window {
    sareea: SareeaApi;
  }
}

export const api: SareeaApi = __SAREEA_TEST_HOOKS__ && new URLSearchParams(location.search).has('mock') ? createMockApi() : window.sareea;
