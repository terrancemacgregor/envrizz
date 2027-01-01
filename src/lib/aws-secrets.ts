import {
  SecretsManagerClient,
  GetSecretValueCommand,
  CreateSecretCommand,
  UpdateSecretCommand,
  DescribeSecretCommand,
  ResourceNotFoundException
} from '@aws-sdk/client-secrets-manager';
import type { SecretStore } from './secret-store';

export interface AWSConfig {
  region?: string;
  profile?: string;
  accountId?: string;
}

export function secretConsoleUrl(secretName: string, region: string): string {
  return `https://${region}.console.aws.amazon.com/secretsmanager/secret?name=${encodeURIComponent(secretName)}&region=${encodeURIComponent(region)}`;
}

export class AWSSecretsManager implements SecretStore {
  readonly label = 'AWS Secrets Manager';
  private client: SecretsManagerClient;
  private region: string;
  private accountId: string;

  constructor(config: AWSConfig = {}) {
    const region = config.region || process.env.AWS_REGION || 'us-east-1';
    const profile = config.profile || process.env.AWS_PROFILE;
    this.region = region;
    this.accountId = config.accountId || process.env.AWS_ACCOUNT_ID || '';

    // No explicit credentials: the SDK's default chain covers environment
    // variables, SSO and static profiles, and instance or container roles
    this.client = new SecretsManagerClient({
      region,
      profile
    });
  }

  private getSecretName(projectName: string): string {
    return projectName;
  }

  async secretExists(projectName: string): Promise<boolean> {
    const secretName = this.getSecretName(projectName);
    
    try {
      await this.client.send(new DescribeSecretCommand({
        SecretId: secretName
      }));
      return true;
    } catch (error) {
      if (error instanceof ResourceNotFoundException) {
        return false;
      }
      throw error;
    }
  }

  async uploadSecret(projectName: string, data: Record<string, string>): Promise<void> {
    const secretName = this.getSecretName(projectName);
    const secretString = JSON.stringify(data);

    const exists = await this.secretExists(projectName);

    if (exists) {
      await this.client.send(new UpdateSecretCommand({
        SecretId: secretName,
        SecretString: secretString
      }));
      console.log(`Updated secret: ${secretName}`);
    } else {
      await this.client.send(new CreateSecretCommand({
        Name: secretName,
        SecretString: secretString,
        Description: `Environment variables for project: ${projectName}`
      }));
      console.log(`Created secret: ${secretName}`);
    }
  }

  async getSecret(projectName: string): Promise<Record<string, string>> {
    const secretName = this.getSecretName(projectName);

    try {
      const response = await this.client.send(new GetSecretValueCommand({
        SecretId: secretName
      }));

      if (response.SecretString) {
        return JSON.parse(response.SecretString);
      }

      throw new Error('Secret has no string value');
    } catch (error) {
      if (error instanceof ResourceNotFoundException) {
        throw new Error(`Secret not found: ${secretName}`);
      }
      throw error;
    }
  }

  async getLastChanged(projectName: string): Promise<Date | undefined> {
    const response = await this.client.send(new DescribeSecretCommand({
      SecretId: this.getSecretName(projectName)
    }));
    return response.LastChangedDate;
  }

  consoleUrl(projectName: string): string {
    return secretConsoleUrl(this.getSecretName(projectName), this.region);
  }

  async testConnection(): Promise<boolean> {
    try {
      await this.client.send(new DescribeSecretCommand({
        SecretId: 'test-connection-check'
      }));
      return true;
    } catch (error) {
      if (error instanceof ResourceNotFoundException) {
        return true;
      }
      console.error('AWS connection test failed:', error);
      return false;
    }
  }
}