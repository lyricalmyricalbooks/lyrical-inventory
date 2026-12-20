import { expect, it, vi } from 'vitest';
import { getGmailProfile } from '../src/gmail.js';

it('retries an empty Gmail read once', async () => {
  const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(''))
    .mockResolvedValueOnce(Response.json({ messagesTotal: 5 }));
  expect(await getGmailProfile({ fetchImpl })).toEqual({ messagesTotal: 5 });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('stops after two truncated responses and never retries denied access', async () => {
  const fetchImpl = vi.fn(async () => new Response('{'));
  await expect(getGmailProfile({ fetchImpl })).rejects.toThrow('incomplete response');
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  const denied = vi.fn(async () => new Response('', { status: 403 }));
  await expect(getGmailProfile({ fetchImpl: denied })).rejects.toThrow('403');
  expect(denied).toHaveBeenCalledTimes(1);
});
