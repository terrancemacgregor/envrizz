import { AWSParameterStore } from './aws-parameters';
import { createStore } from './secret-store';
import { AWSSecretsManager } from './aws-secrets';

// A small in-memory Parameter Store that pages and rejects what AWS rejects
const mockParams = new Map<string, { Name: string; Value: string; Type: string; LastModifiedDate: Date }>();
const mockCalls: { type: string; [key: string]: unknown }[] = [];

jest.mock('@aws-sdk/client-ssm', () => {
  const command = (type: string) => jest.fn((input) => ({ ...input, type }));
  return {
    SSMClient: jest.fn(() => ({
      send: async (c: { type: string; Path: string; NextToken?: string; Name: string; Value: string; Type: string; Names: string[] }) => {
        mockCalls.push(c);
        if (c.type === 'get') {
          const all = [...mockParams.values()].filter(p => p.Name.startsWith(c.Path + '/'));
          const start = Number(c.NextToken || 0);
          const end = start + 10;
          return { Parameters: all.slice(start, end), NextToken: end < all.length ? String(end) : undefined };
        }
        if (c.type === 'put') {
          if (!c.Value || c.Value.includes('{{')) throw new Error('ValidationException');
          mockParams.set(c.Name, { Name: c.Name, Value: c.Value, Type: c.Type, LastModifiedDate: new Date() });
          return {};
        }
        if (c.Names.length > 10) throw new Error('ValidationException');
        c.Names.forEach(n => mockParams.delete(n));
        return {};
      },
    })),
    GetParametersByPathCommand: command('get'),
    PutParameterCommand: command('put'),
    DeleteParametersCommand: command('delete'),
  };
});

const puts = () => mockCalls.filter(c => c.type === 'put');

describe('AWSParameterStore', () => {
  const store = new AWSParameterStore({ region: 'us-east-1' });

  beforeEach(() => {
    mockParams.clear();
    mockCalls.length = 0;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('reads back exactly what was pushed, across pages', async () => {
    const data: Record<string, string> = {
      '.env.EMPTY': '',
      '.env.TEMPLATE': 'hello {{name}}',
      '.env.PREFIXED': 'envrizz:base64:abc',
      '.env.local.UNICODE': 'caf\u00e9 \u2714',
    };
    for (let i = 0; i < 25; i++) data[`.env.dev.KEY_${i}`] = `v${i}`;
    await store.uploadSecret('my-project', data);
    expect(await store.getSecret('my-project')).toEqual(data);
  });

  it('writes encrypted, free tier parameters named by file and key', async () => {
    await store.uploadSecret('@acme/app', { '.env.dev.PORT': '3000' });
    expect(puts()[0]).toMatchObject({
      Name: '/acme/app/.env.dev/PORT', Value: '3000', Type: 'SecureString', Tier: 'Standard',
    });
  });

  it('writes only changed values and removes variables that are gone', async () => {
    const data: Record<string, string> = { '.env.A': '1', '.env.B': '2' };
    for (let i = 0; i < 12; i++) data[`.env.OLD_${i}`] = 'x';
    await store.uploadSecret('app', data);
    mockCalls.length = 0;
    await store.uploadSecret('app', { '.env.A': '1', '.env.B': 'new' });
    expect(puts().map(c => c.Name)).toEqual(['/app/.env/B']);
    expect(await store.getSecret('app')).toEqual({ '.env.A': '1', '.env.B': 'new' });
  });

  it('never reads or deletes parameters it did not create', async () => {
    for (const Name of ['/app/db/password', '/app/web/.env/PORT', '/app-two/.env/PORT']) {
      mockParams.set(Name, { Name, Value: 'theirs', Type: 'String', LastModifiedDate: new Date() });
    }
    await store.uploadSecret('app', { '.env.A': '1' });
    expect(await store.getSecret('app')).toEqual({ '.env.A': '1' });
    expect(mockParams.size).toBe(4);
  });

  it('writes nothing when any value is too big or any name is invalid', async () => {
    await expect(store.uploadSecret('app', { '.env.A': '1', '.env.CERT': 'x'.repeat(4097) })).rejects.toThrow('CERT in .env is over the 4 KB limit');
    await expect(store.uploadSecret('app', { '.env.A': '1', '.env.BAD KEY': 'x' })).rejects.toThrow('cannot be stored');
    expect(mockCalls).toHaveLength(0);
  });

  it('rejects project names AWS does not allow', async () => {
    await expect(store.getSecret('my project')).rejects.toThrow('cannot be used');
    await expect(store.getSecret('aws-tools')).rejects.toThrow('reserves');
  });

  it('explains when nothing is stored', async () => {
    await expect(store.getSecret('app')).rejects.toThrow('No parameters found under /app');
    expect(await store.getLastChanged('app')).toBeUndefined();
  });
});

describe('createStore', () => {
  it('uses Secrets Manager unless told otherwise', () => {
    expect(createStore(undefined)).toBeInstanceOf(AWSSecretsManager);
    expect(createStore('parameter-store')).toBeInstanceOf(AWSParameterStore);
    expect(() => createStore('vault')).toThrow('Unknown store "vault". Use one of: secrets-manager, parameter-store');
  });
});
