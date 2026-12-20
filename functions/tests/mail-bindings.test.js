import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('firebase-functions/v2', async (original) => ({ ...(await original()), setGlobalOptions: vi.fn() }));

const keys = (fn) => fn.__endpoint.secretEnvironmentVariables.map((secret) => secret.key);
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
describe('mail secret bindings', () => {
    it('uses Gmail without MAIL_API_KEY by default', async () => {
        vi.stubEnv('USE_TRANSACTIONAL_MAIL', '');
        vi.resetModules();
        const { mail, money, tick } = await import('../src/index.js');
        const { MAIL_API_KEY } = await import('../src/secrets.js');
        expect(MAIL_API_KEY).toBeNull();
        for (const fn of [mail, money, tick]) expect(keys(fn)).not.toContain('MAIL_API_KEY');
        expect(keys(mail)).toEqual(expect.arrayContaining(['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY']));
        expect(keys(tick)).toEqual(expect.arrayContaining(keys(mail)));

    });
    it('binds MAIL_API_KEY when transactional mail is explicitly enabled', async () => {
        vi.stubEnv('USE_TRANSACTIONAL_MAIL', 'true');
        vi.resetModules();
        const { mail, money, tick } = await import('../src/index.js');
        const { MAIL_API_KEY } = await import('../src/secrets.js');
        expect(MAIL_API_KEY).not.toBeNull();
        for (const fn of [mail, money, tick]) expect(keys(fn)).toContain('MAIL_API_KEY');

    });
});