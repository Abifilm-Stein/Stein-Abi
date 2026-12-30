import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerStatus } from './server-status';

describe('ServerStatus', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('closes the site when the server is gone and opens it again by itself', async () => {
    const answer = vi.fn().mockRejectedValue(new TypeError('offline'));
    vi.stubGlobal('fetch', answer);
    const status = TestBed.inject(ServerStatus);
    await status.check();
    expect(status.offline()).toBe(true);
    answer.mockResolvedValue(new Response('ok'));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(status.offline()).toBe(false);
  });

  it('treats an error page of the proxy as offline, one lost request not', async () => {
    const status = TestBed.inject(ServerStatus);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 502 })));
    await status.check();
    expect(status.offline()).toBe(true);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError()).mockResolvedValue(new Response('ok')));
    await status.check();
    expect(status.offline()).toBe(false);
  });
});
