import * as fs from 'fs';
import * as path from 'path';

export interface EnvVariable {
  file: string;
  key: string;
  value: string;
}

export interface EnvData {
  [key: string]: string;
}

export class EnvParser {
  private projectRoot: string;
  private exclude: string[];

  constructor(projectRoot: string = process.cwd(), exclude: string[] = ['.env.example', '.env.sample']) {
    this.projectRoot = projectRoot;
    this.exclude = exclude;
  }

  static parseEnvString(content: string): EnvData {
    const result: EnvData = {};

    for (const line of content.split('\n')) {
      const trimmed = line.trim();

      // Skip empty lines and comments
      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }

      // Find the first = sign
      const eqIndex = trimmed.indexOf('=');
      if (eqIndex === -1) {
        continue;
      }

      const key = trimmed.substring(0, eqIndex).trim();
      let value = trimmed.substring(eqIndex + 1);

      // Strip surrounding quotes (double or single) - must have matching pair
      if (
        value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) ||
         (value.startsWith("'") && value.endsWith("'")))
      ) {
        value = value.slice(1, -1);
      }

      if (key) {
        result[key] = value;
      }
    }

    return result;
  }

  // Quote a value when written raw it would not read back the same, here or in dotenv
  static formatEnvValue(value: string): string {
    if (!/[\s#"'`\\]/.test(value)) {
      return value;
    }

    // Prefer double quotes so \n in a value means a newline, as it did when it was pushed
    if (value.includes('"') && !value.includes("'")) {
      return `'${value}'`;
    }

    return `"${value}"`;
  }

  static stringifyEnv(data: EnvData): string {
    return Object.entries(data)
      .map(([key, value]) => `${key}=${EnvParser.formatEnvValue(value)}`)
      .join('\n');
  }

  async findEnvFiles(): Promise<string[]> {
    const entries = await fs.promises.readdir(this.projectRoot);
    const files = entries.filter(
      (file) =>
        (file === '.env' || file.startsWith('.env.')) &&
        !this.exclude.includes(file)
    );
    return files;
  }

  parseEnvFile(filePath: string): EnvData {
    const absolutePath = path.resolve(this.projectRoot, filePath);

    // Prevent path traversal
    if (!absolutePath.startsWith(this.projectRoot + path.sep) && absolutePath !== this.projectRoot) {
      throw new Error(`Path traversal detected: ${filePath}`);
    }

    if (!fs.existsSync(absolutePath)) {
      throw new Error(`File not found: ${absolutePath}`);
    }

    const content = fs.readFileSync(absolutePath, 'utf-8');
    return EnvParser.parseEnvString(content);
  }

  async getAllEnvVariables(): Promise<EnvVariable[]> {
    const envFiles = await this.findEnvFiles();
    const variables: EnvVariable[] = [];

    for (const file of envFiles) {
      try {
        const parsed = this.parseEnvFile(file);
        
        for (const [key, value] of Object.entries(parsed)) {
          variables.push({
            file,
            key,
            value
          });
        }
      } catch (error) {
        console.error(`Error parsing ${file}:`, error);
      }
    }

    return variables;
  }

  formatForAWS(variables: EnvVariable[]): Record<string, string> {
    const formatted: Record<string, string> = {};

    for (const variable of variables) {
      const awsKey = `${variable.file}.${variable.key}`;
      formatted[awsKey] = variable.value;
    }

    return formatted;
  }

  parseFromAWS(awsData: Record<string, string>): Map<string, EnvData> {
    const fileMap = new Map<string, EnvData>();

    for (const [awsKey, value] of Object.entries(awsData)) {
      const lastDotIndex = awsKey.lastIndexOf('.');
      if (lastDotIndex === -1) continue;

      const file = awsKey.substring(0, lastDotIndex);
      const key = awsKey.substring(lastDotIndex + 1);

      if (!fileMap.has(file)) {
        fileMap.set(file, {});
      }

      fileMap.get(file)![key] = value;
    }

    return fileMap;
  }
}