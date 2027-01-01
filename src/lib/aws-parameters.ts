import {
  SSMClient,
  GetParametersByPathCommand,
  PutParameterCommand,
  DeleteParametersCommand,
  Parameter
} from '@aws-sdk/client-ssm';
import type { AWSConfig } from './aws-secrets';
import type { SecretStore } from './secret-store';

// The most a free, standard tier parameter can hold
const MAX_VALUE_BYTES = 4096;
const DELETE_BATCH_SIZE = 10;

// Parameter Store rejects empty values and values containing {{ }}, which are
// both fine in a .env file, so those are stored encoded behind this prefix
const ENCODED_PREFIX = 'envrizz:base64:';

function encodeValue(value: string): string {
  if (value !== '' && !value.includes('{{') && !value.startsWith(ENCODED_PREFIX)) {
    return value;
  }
  return ENCODED_PREFIX + Buffer.from(value, 'utf-8').toString('base64');
}

function decodeValue(value: string): string {
  if (!value.startsWith(ENCODED_PREFIX)) return value;
  return Buffer.from(value.slice(ENCODED_PREFIX.length), 'base64').toString('utf-8');
}

// Keeps one encrypted parameter per variable: /my-project/.env.dev/PORT
export class AWSParameterStore implements SecretStore {
  readonly label = 'AWS Parameter Store';
  private client: SSMClient;
  private region: string;

  constructor(config: AWSConfig = {}) {
    this.region = config.region || process.env.AWS_REGION || 'us-east-1';
    this.client = new SSMClient({
      region: this.region,
      profile: config.profile || process.env.AWS_PROFILE,
      // Writes are limited to a few per second, so wait and retry when throttled
      maxAttempts: 10
    });
  }

  private getPath(projectName: string): string {
    // npm scopes: @acme/app is stored under /acme/app
    const name = projectName.replace(/^@/, '').replace(/^\/+|\/+$/g, '');
    if (!/^[\w.-]+(\/[\w.-]+)*$/.test(name)) {
      throw new Error(`Project name "${projectName}" cannot be used in Parameter Store. Use only letters, numbers, and . - _ /`);
    }
    if (/^(aws|ssm)/i.test(name)) {
      throw new Error(`Project name "${projectName}" cannot be used in Parameter Store. AWS reserves names that start with "aws" or "ssm"`);
    }
    return `/${name}`;
  }

  // Only parameters laid out as <project>/.env*/<KEY> are ours. Anything else
  // under the same path belongs to someone else and is never read or deleted.
  private async listParameters(projectPath: string): Promise<Map<string, Parameter>> {
    const found = new Map<string, Parameter>();
    let nextToken: string | undefined;

    do {
      const response = await this.client.send(new GetParametersByPathCommand({
        Path: projectPath,
        Recursive: true,
        WithDecryption: true,
        NextToken: nextToken
      }));
      for (const parameter of response.Parameters || []) {
        const name = (parameter.Name || '').slice(projectPath.length + 1);
        if (/^\.env[^/]*\/[^/]+$/.test(name)) {
          found.set(parameter.Name!, parameter);
        }
      }
      nextToken = response.NextToken;
    } while (nextToken);

    return found;
  }

  private toParameters(projectPath: string, data: Record<string, string>): Map<string, string> {
    const parameters = new Map<string, string>();
    for (const [fileAndKey, raw] of Object.entries(data)) {
      const dot = fileAndKey.lastIndexOf('.');
      const file = fileAndKey.slice(0, dot);
      const key = fileAndKey.slice(dot + 1);
      if (!/^[\w.-]+$/.test(file) || !/^[\w-]+$/.test(key)) {
        throw new Error(`${key} in ${file} cannot be stored in Parameter Store. Names can use only letters, numbers, and . - _`);
      }
      const value = encodeValue(raw);
      if (Buffer.byteLength(value, 'utf-8') > MAX_VALUE_BYTES) {
        throw new Error(`${key} in ${file} is over the 4 KB limit for a free parameter. Shorten it, or use the secrets-manager store`);
      }
      parameters.set(`${projectPath}/${file}/${key}`, value);
    }
    return parameters;
  }

  async uploadSecret(projectName: string, data: Record<string, string>): Promise<void> {
    const projectPath = this.getPath(projectName);
    // Check everything first, so a bad value cannot leave a half-finished push
    const wanted = this.toParameters(projectPath, data);
    const existing = await this.listParameters(projectPath);

    let written = 0;
    for (const [name, value] of wanted) {
      const current = existing.get(name);
      if (current?.Value === value && current.Type === 'SecureString') continue;
      await this.client.send(new PutParameterCommand({
        Name: name,
        Value: value,
        Type: 'SecureString',
        Tier: 'Standard',
        Overwrite: true
      }));
      written++;
    }

    // A push replaces what was there, so drop variables that are gone locally
    const stale = [...existing.keys()].filter(name => !wanted.has(name));
    for (let i = 0; i < stale.length; i += DELETE_BATCH_SIZE) {
      await this.client.send(new DeleteParametersCommand({
        Names: stale.slice(i, i + DELETE_BATCH_SIZE)
      }));
    }

    console.log(`Parameters under ${projectPath}: ${written} written, ${wanted.size - written} unchanged, ${stale.length} removed`);
  }

  async getSecret(projectName: string): Promise<Record<string, string>> {
    const projectPath = this.getPath(projectName);
    const parameters = await this.listParameters(projectPath);
    if (parameters.size === 0) {
      throw new Error(`No parameters found under ${projectPath}`);
    }

    const data: Record<string, string> = {};
    for (const [name, parameter] of parameters) {
      const [file, key] = name.slice(projectPath.length + 1).split('/');
      data[`${file}.${key}`] = decodeValue(parameter.Value || '');
    }
    return data;
  }

  async getLastChanged(projectName: string): Promise<Date | undefined> {
    const parameters = await this.listParameters(this.getPath(projectName));
    const times = [...parameters.values()].flatMap(p => p.LastModifiedDate ? [p.LastModifiedDate.getTime()] : []);
    return times.length ? new Date(Math.max(...times)) : undefined;
  }

  consoleUrl(): string {
    return `https://${this.region}.console.aws.amazon.com/systems-manager/parameters?region=${encodeURIComponent(this.region)}`;
  }
}
