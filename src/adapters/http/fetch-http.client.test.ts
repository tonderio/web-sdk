import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FetchHttpClient } from './fetch-http.client';
import { rejectionOf } from '../../test-support/rejection';
import { AppError } from '../../shared/errors/AppError';
import { ErrorKeyEnum } from '../../shared/errors/ErrorKeyEnum';

const BASE = 'https://sandbox.tonder.io';
const API_KEY = 'pk_test_123';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('FetchHttpClient', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('composes the URL as base + path and injects auth + content-type headers', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
    const client = new FetchHttpClient(BASE, API_KEY);

    await client.request({
      method: 'GET',
      path: '/api/v1/payments/business/pk_test_123',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${BASE}/api/v1/payments/business/pk_test_123`);
    expect(init.method).toBe('GET');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Token ${API_KEY}`);
    expect(headers['Content-Type']).toBe('application/json');
  });

  describe('Authorization', () => {
    const authFor = async (
      apiKey: string,
      options: { core?: boolean } | undefined,
      headers?: Record<string, string>,
    ) => {
      fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
      await new FetchHttpClient(BASE, apiKey, options).request({
        method: 'GET',
        path: '/x',
        headers,
      });
      return (fetchMock.mock.calls[0][1].headers as Record<string, string>)
        .Authorization;
    };

    it('sends Bearer for a pk_ key on a core client', async () => {
      expect(await authFor('pk_live_abc', { core: true })).toBe(
        'Bearer pk_live_abc',
      );
    });

    it('keeps Token for a pk_ key on a non-core client', async () => {
      expect(await authFor('pk_live_abc', undefined)).toBe('Token pk_live_abc');
    });

    it('keeps Token for a v1 key on a core client', async () => {
      expect(await authFor('v1key', { core: true })).toBe('Token v1key');
    });

    it('lets a per-request Authorization (secure token) override it', async () => {
      expect(
        await authFor(
          'pk_live_abc',
          { core: true },
          {
            Authorization: 'Bearer secure',
          },
        ),
      ).toBe('Bearer secure');
    });
  });

  it('merges per-request headers over the defaults and forwards the signal', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
    const client = new FetchHttpClient(BASE, API_KEY);
    const controller = new AbortController();

    await client.request({
      method: 'POST',
      path: '/x',
      body: { a: 1 },
      headers: { 'X-Custom': 'y' },
      signal: controller.signal,
    });

    const [, init] = fetchMock.mock.calls[0];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Custom']).toBe('y');
    expect(headers.Authorization).toBe(`Token ${API_KEY}`);
    expect(init.body).toBe(JSON.stringify({ a: 1 }));
    expect(init.signal).toBe(controller.signal);
  });

  it('sends X-App-Origin: sdk/web on a plain GET request', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
    const client = new FetchHttpClient(BASE, API_KEY);

    await client.request({ method: 'GET', path: '/x' });

    const [, init] = fetchMock.mock.calls[0];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-App-Origin']).toBe('sdk/web');
  });

  it('X-App-Origin survives when per-request headers are supplied', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
    const client = new FetchHttpClient(BASE, API_KEY);

    await client.request({
      method: 'POST',
      path: '/x',
      body: { a: 1 },
      headers: { 'X-Custom': 'z' },
    });

    const [, init] = fetchMock.mock.calls[0];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Custom']).toBe('z');
    expect(headers['X-App-Origin']).toBe('sdk/web');
  });

  it('omits X-App-Origin when the client is created with appOrigin disabled', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
    const client = new FetchHttpClient(BASE, API_KEY, { appOrigin: false });

    await client.request({
      method: 'POST',
      path: '/acq-kushki/subscription/token',
      headers: { Authorization: `Token ${API_KEY}` },
      body: { a: 1 },
    });

    const [, init] = fetchMock.mock.calls[0];
    const headers = init.headers as Record<string, string>;
    expect(headers).not.toHaveProperty('X-App-Origin');
    expect(headers.Authorization).toBe(`Token ${API_KEY}`);
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('X-App-Origin is present even if caller passes an explicit headers object that omits it', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
    const client = new FetchHttpClient(BASE, API_KEY);

    await client.request({
      method: 'GET',
      path: '/x',
      headers: { Authorization: 'Token override' },
    });

    const [, init] = fetchMock.mock.calls[0];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-App-Origin']).toBe('sdk/web');
  });

  it('returns parsed JSON on a 2xx response', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ vault_id: 'v1' }, 200));
    const client = new FetchHttpClient(BASE, API_KEY);

    const result = await client.request<{ vault_id: string }>({
      method: 'GET',
      path: '/x',
    });

    expect(result).toEqual({ vault_id: 'v1' });
  });

  it('maps a 4xx response to AppError(REQUEST_FAILED) with the right status_code', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: 'nope' }, 404));
    const client = new FetchHttpClient(BASE, API_KEY);

    await expect(
      client.request({ method: 'GET', path: '/x' }),
    ).rejects.toMatchObject({
      code: ErrorKeyEnum.REQUEST_FAILED,
      status_code: 404,
    });
  });

  it('maps a 5xx response to AppError(REQUEST_FAILED) with status_code 500', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: 'boom' }, 500));
    const client = new FetchHttpClient(BASE, API_KEY);

    const err = await rejectionOf(() =>
      client.request({ method: 'GET', path: '/x' }),
    );
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe(ErrorKeyEnum.REQUEST_FAILED);
    expect(err.status_code).toBe(500);
  });

  it('does not carry the error response body onto the merchant-facing error', async () => {
    // A backend error body routinely contains a stack trace, an internal
    // service name and a database constraint. None of it may reach a merchant.
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          detail: 'Traceback (most recent call last): File "/srv/app/x.py"',
          service: 'internal-ledger-service',
          db: 'duplicate key value violates unique constraint "tx_pkey"',
        },
        502,
      ),
    );
    const client = new FetchHttpClient(BASE, API_KEY);

    const err = await rejectionOf(() =>
      client.request({ method: 'GET', path: '/x' }),
    );

    expect(Object.keys(err.details).sort()).toEqual([
      'code',
      'status_code',
      'system_error',
    ]);
    // Whole-object sweep: a future change that reintroduces the body anywhere
    // reachable — details, originalError, message — fails here.
    expect(
      JSON.stringify({
        details: err.details,
        originalError: err.originalError,
        message: err.message,
      }),
    ).not.toMatch(/internal-ledger-service|tx_pkey|Traceback/);
    // The explicit status_code is the part that MUST keep propagating.
    expect(err.status_code).toBe(502);
  });

  it('carries only the short machine code of a structured error body', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'operations_disabled',
            message: 'Traceback: internal-ledger-service',
            type: 'unavailable',
          },
          request_id: 'req-1',
        },
        503,
      ),
    );
    const client = new FetchHttpClient(BASE, API_KEY);

    const err = await rejectionOf(() =>
      client.request({ method: 'POST', path: '/x', body: {} }),
    );

    expect(err.status_code).toBe(503);
    expect(err.originalError).toEqual({ error_code: 'operations_disabled' });
    expect(JSON.stringify(err.originalError)).not.toMatch(/internal-ledger/);
  });

  it.each([
    ['a free-text code', { error: { code: 'DROP TABLE; --' } }],
    ['a non-string code', { error: { code: 42 } }],
    ['a plain-string error', { error: 'Invalid request data' }],
  ])('carries no code for %s', async (_label, body) => {
    fetchMock.mockResolvedValue(jsonResponse(body, 400));
    const client = new FetchHttpClient(BASE, API_KEY);

    const err = await rejectionOf(() =>
      client.request({ method: 'GET', path: '/x' }),
    );

    expect(err.originalError).toBeUndefined();
  });

  it('maps a network rejection to AppError(REQUEST_FAILED)', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const client = new FetchHttpClient(BASE, API_KEY);

    await expect(
      client.request({ method: 'GET', path: '/x' }),
    ).rejects.toMatchObject({ code: ErrorKeyEnum.REQUEST_FAILED });
  });

  it('maps an AbortError to AppError(REQUEST_ABORTED)', async () => {
    const abortError = Object.assign(new Error('aborted'), {
      name: 'AbortError',
    });
    fetchMock.mockRejectedValue(abortError);
    const client = new FetchHttpClient(BASE, API_KEY);

    await expect(
      client.request({ method: 'GET', path: '/x' }),
    ).rejects.toMatchObject({ code: ErrorKeyEnum.REQUEST_ABORTED });
  });
});
