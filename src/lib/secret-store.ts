import { AWSConfig, AWSSecretsManager } from './aws-secrets';
import { AWSParameterStore } from './aws-parameters';

// Where a project's env variables are kept. Data is keyed by file and name,
// for example { '.env.dev.PORT': '3000' }. Implement this to add a new store.
export interface SecretStore {
  readonly label: string;
  // Replace everything stored for the project with this data
  uploadSecret(projectName: string, data: Record<string, string>): Promise<void>;
  getSecret(projectName: string): Promise<Record<string, string>>;
  getLastChanged(projectName: string): Promise<Date | undefined>;
  consoleUrl(projectName: string): string;
}

const STORES = {
  'secrets-manager': (config: AWSConfig): SecretStore => new AWSSecretsManager(config),
  'parameter-store': (config: AWSConfig): SecretStore => new AWSParameterStore(config),
};

export type StoreType = keyof typeof STORES;

export const STORE_TYPES = Object.keys(STORES) as StoreType[];

// Projects set up before stores could be chosen have no setting
export const DEFAULT_STORE: StoreType = 'secrets-manager';

export function parseStoreType(value: string = DEFAULT_STORE): StoreType {
  if (!STORE_TYPES.includes(value as StoreType)) {
    throw new Error(`Unknown store "${value}". Use one of: ${STORE_TYPES.join(', ')}`);
  }
  return value as StoreType;
}

export function createStore(type: string | undefined, config: AWSConfig = {}): SecretStore {
  return STORES[parseStoreType(type)](config);
}
