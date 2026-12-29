/**
 * POST /api/dashboard/servers/:serverId/renew
 */

const fs = require('fs');

jest.mock('../settings.json', () => ({}), { virtual: true });
jest.mock('node-fetch', () => jest.fn());
jest.mock('../misc/log', () => jest.fn());
jest.mock('../lib/integrations', () => ({ triggerEvent: jest.fn() }));
jest.mock('../middleware/apiAuth', () => ({ requireApiKey: () => (req, res, next) => next() }));

const fetch = require('node-fetch');
const dashboardApi = require('../api/dashboard-api');

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1700000000000;
const ROUTE = '/api/dashboard/servers/:serverId/renew';

describe('dashboard API server renewal', () => {
  let store, renewal, unsuspendOk, serverStatus;

  const db = {
    get: async (key) => store[key],
    set: async (key, value) => { store[key] = value; },
    delete: async (key) => { delete store[key]; },
  };

  async function renew() {
    const routes = {};
    const add = (path, ...handlers) => { routes[path] = handlers[handlers.length - 1]; };
    const app = { post: add, get: () => {}, patch: () => {}, delete: () => {}, put: () => {} };
    await dashboardApi.load(app, db);

    const res = { statusCode: 200 };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; return res; };
    await routes[ROUTE]({ params: { serverId: '5' }, body: {} }, res);
    return res;
  }

  const calledUrls = () => fetch.mock.calls.map(([url]) => url);

  beforeEach(() => {
    store = {};
    renewal = { enabled: true, renewalperiod: 30 };
    unsuspendOk = true;
    serverStatus = 200;
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    jest.spyOn(fs, 'readFileSync').mockImplementation(() => JSON.stringify({
      pterodactyl: { domain: 'https://panel.example.com', key: 'key' },
      api: { client: { allow: { renewsuspendsystem: renewal } } },
    }));
    fetch.mockReset();
    fetch.mockImplementation(async (url) => url.endsWith('/unsuspend')
      ? { ok: unsuspendOk, status: unsuspendOk ? 204 : 500 }
      : { ok: serverStatus === 200, status: serverStatus, json: async () => ({ attributes: { id: 5, name: 'Test' } }) });
  });

  afterEach(() => jest.restoreAllMocks());

  it('extends the current expiration date and never reinstalls', async () => {
    store['server-expiry-5'] = NOW + 2 * DAY;
    const res = await renew();

    expect(res.statusCode).toBe(200);
    expect(store['server-expiry-5']).toBe(NOW + 32 * DAY);
    expect(res.body.data).toEqual({
      serverId: 5, expiresAt: new Date(NOW + 32 * DAY).toISOString(), unsuspended: false,
    });
    expect(calledUrls()).toEqual(['https://panel.example.com/api/application/servers/5']);
  });

  it('counts from now and unsuspends when the server has expired', async () => {
    store['server-expiry-5'] = NOW - 5 * DAY;
    store['server-suspended-5'] = true;
    const res = await renew();

    expect(res.body.data.unsuspended).toBe(true);
    expect(store).toEqual({ 'server-expiry-5': NOW + 30 * DAY });
    expect(calledUrls()[1]).toBe('https://panel.example.com/api/application/servers/5/unsuspend');
  });

  it('changes nothing when unsuspending fails', async () => {
    store = { 'server-expiry-5': NOW - 5 * DAY, 'server-suspended-5': true };
    unsuspendOk = false;
    const res = await renew();

    expect(res.statusCode).toBe(502);
    expect(store).toEqual({ 'server-expiry-5': NOW - 5 * DAY, 'server-suspended-5': true });
  });

  it('does not give an expiration date to a server that never expires', async () => {
    const res = await renew();
    expect(res.statusCode).toBe(409);
    expect(store).toEqual({});
  });

  it('refuses when the renewal system is disabled', async () => {
    store['server-expiry-5'] = NOW + DAY;
    renewal.enabled = false;
    const res = await renew();
    expect(res.statusCode).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown server', async () => {
    serverStatus = 404;
    expect((await renew()).statusCode).toBe(404);
  });
});
