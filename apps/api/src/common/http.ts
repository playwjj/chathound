/**
 * Outgoing HTTP to stores and model providers goes through here so tests can
 * swap in fakes (external.fetch = ...). Production uses the global fetch.
 */
export const external: { fetch: (url: string, init: RequestInit) => Promise<Response> } = {
  fetch: (url, init) => fetch(url, init),
};
