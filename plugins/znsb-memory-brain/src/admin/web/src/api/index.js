const BASE = '/api';

async function request(method, path, body) {
  const options = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (body) options.body = JSON.stringify(body);
  const res = await fetch(`${BASE}${path}`, options);
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || 'Unknown error');
  return json.data;
}

export const api = {
  getCards: () => request('GET', '/cards'),
  getCardDetail: (vaultPath) => request('GET', `/cards?path=${encodeURIComponent(vaultPath)}`),
  deleteRecord: (recordId) => request('DELETE', `/records?id=${encodeURIComponent(recordId)}`),
  deleteRecords: (ids) => request('DELETE', '/records', { ids }),
  deleteCardRecords: (vaultPath) => request('DELETE', `/cards/records?path=${encodeURIComponent(vaultPath)}`),
  syncCard: (vaultPath) => request('POST', `/sync/card?path=${encodeURIComponent(vaultPath)}`),
  syncAll: () => request('POST', '/sync/all'),

  // Config & setup
  getConfig: () => request('GET', '/config'),
  saveConfig: (config) => request('POST', '/config', config),
  setup: (data) => request('POST', '/setup', data),
  getEnvStatus: (host, port) => request('GET', `/status/env?host=${encodeURIComponent(host || '')}&port=${encodeURIComponent(port || '')}`),
  browseFs: (dirPath) => request('GET', `/fs/browse?path=${encodeURIComponent(dirPath || '')}`),
};
