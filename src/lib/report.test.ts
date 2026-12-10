import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildReport, renderReport, escapeHtml, secretConsoleUrl,
  findProductLogo, loadLogo, logoTitle, ReportInput,
} from './report';
import { EnvData } from './env-parser';

const aws = {
  '.env.local.API_URL': 'https://api',
  '.env.local.PORT': '3000',
  '.env.local.TOKEN': 'aws-token-value',
  '.env.prod.API_URL': 'https://prod-api',
  '.env.prod.PORT': '3000',
};

function input(overrides: Partial<ReportInput> = {}): ReportInput {
  return {
    title: 'Catfish',
    secretName: 'catfish',
    region: 'us-east-1',
    generatedAt: new Date('2026-12-09T12:00:00Z'),
    awsData: aws,
    localFiles: new Map<string, EnvData>([
      ['.env.local', { API_URL: 'https://api', TOKEN: 'changed', NEW_KEY: 'x' }],
      ['.env.test', { API_URL: 'https://test-api', TOKEN: 'changed', NEW_KEY: 'x' }],
    ]),
    ...overrides,
  };
}

function check(data: ReturnType<typeof buildReport>, file: string) {
  return data.checks.find(c => c.file === file)!;
}

describe('report', () => {
  describe('files', () => {
    it('lists every env file, where it lives, and its key count', () => {
      expect(buildReport(input()).files).toEqual([
        { file: '.env.local', onMachine: true, inAws: true, keyCount: 3 },
        { file: '.env.prod', onMachine: false, inAws: true, keyCount: 2 },
        { file: '.env.test', onMachine: true, inAws: false, keyCount: 3 },
      ]);
    });
  });

  describe('environment check', () => {
    it('compares a file with AWS and lists AWS problems first', () => {
      const local = check(buildReport(input()), '.env.local');
      expect(local.rows.map(r => [r.key, r.aws])).toEqual([
        ['NEW_KEY', 'not-in-aws'],
        ['PORT', 'not-on-machine'],
        ['TOKEN', 'differs'],
        ['API_URL', 'matches'],
      ]);
    });

    it('compares a file with every other env file', () => {
      const local = check(buildReport(input()), '.env.local');
      expect(local.others).toEqual(['.env.prod', '.env.test']);
      const byKey = Object.fromEntries(local.rows.map(r => [r.key, r.others]));
      expect(byKey.API_URL).toEqual(['different', 'different']);
      expect(byKey.TOKEN).toEqual(['missing', 'same']);
      expect(byKey.PORT).toEqual(['same', 'missing']);
    });

    it('skips the AWS comparison for a file on one side only', () => {
      const data = buildReport(input());
      expect(check(data, '.env.test').rows.every(r => r.aws === undefined)).toBe(true);
      expect(check(data, '.env.test').fixes).toEqual(['.env.test is not in AWS yet. Run envrizz push to store it.']);
      expect(check(data, '.env.prod').fixes).toEqual(['.env.prod is not on your machine. Run envrizz pull to get it.']);
    });

    it('names the command that fixes each AWS problem', () => {
      const fixes = check(buildReport(input()), '.env.local').fixes.join('\n');
      expect(fixes).toContain('NEW_KEY is only on your machine. Run envrizz push');
      expect(fixes).toContain('TOKEN has a different value on your machine');
      expect(fixes).toContain('PORT is in AWS but not on your machine');
    });
  });

  describe('.env.example', () => {
    it('previews the file generate-example would write when there is none', () => {
      const example = buildReport(input({ comments: { API_URL: 'Where the API lives' } })).example;
      expect(example.exists).toBe(false);
      expect(example.sourceFiles).toEqual(['.env.local', '.env.test']);
      expect(example.preview).toContain('# Keys common to: .env.local, .env.test');
      expect(example.preview).toContain('# Where the API lives\nAPI_URL=\n');
      expect(example.preview).toContain('# TODO: add description for TOKEN\nTOKEN=\n');
      expect(example.preview).not.toContain('https://api');
    });

    it('lists keys missing from an existing .env.example and keys it has extra', () => {
      const example = buildReport(input({ example: { API_URL: '', OLD_KEY: '' } })).example;
      expect(example).toMatchObject({ exists: true, keyCount: 2, missing: ['TOKEN', 'NEW_KEY'], extra: ['OLD_KEY'] });
    });
  });

  describe('renderReport', () => {
    it('never writes a value into the HTML', () => {
      const html = renderReport(buildReport(input()));
      for (const value of ['https://api', 'https://prod-api', 'https://test-api', 'aws-token-value', 'changed']) {
        expect(html).not.toContain(value);
      }
      expect(html).toContain('TOKEN');
    });

    it('has the three tabs, the product title, and a plain AWS link', () => {
      const html = renderReport(buildReport(input()));
      expect(html).toContain('data-tab="files"');
      expect(html).toContain('data-tab="check"');
      expect(html).toContain('data-tab="example"');
      expect(html).toContain('<h1>Catfish</h1>');
      expect(html).toContain('<p>Secrets report</p>');
      expect(html).toContain('class="aws-link" href="https://us-east-1.console.aws.amazon.com/secretsmanager/secret?name=catfish&amp;region=us-east-1"');
      expect(html).not.toContain('prefers-color-scheme');
    });

    it('embeds the logo when there is one', () => {
      const html = renderReport(buildReport(input({ logo: { mime: 'image/svg+xml', base64: 'PHN2Zz4=' } })));
      expect(html).toContain('src="data:image/svg+xml;base64,PHN2Zz4="');
    });

    it('escapes key names, file names, and the title', () => {
      const html = renderReport(buildReport(input({
        title: '<img src=x onerror=alert(1)>',
        awsData: { '.env.dev.<b>KEY</b>': 'x' },
        localFiles: new Map(),
      })));
      expect(html).not.toContain('<b>KEY</b>');
      expect(html).not.toContain('<img src=x');
      expect(html).toContain('&lt;b&gt;KEY&lt;/b&gt;');
    });

    it('explains when there are no env files anywhere', () => {
      const html = renderReport(buildReport(input({ awsData: {}, localFiles: new Map() })));
      expect(html).toContain('No env files on this machine or in AWS');
      expect(html).toContain('There are no env files on this machine to build one from');
    });
  });

  describe('product logo', () => {
    let dir: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envrizz-logo-'));
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('finds an app icon one folder down and reads its title', () => {
      fs.mkdirSync(path.join(dir, 'webapp', 'app'), { recursive: true });
      const file = path.join(dir, 'webapp', 'app', 'icon.svg');
      fs.writeFileSync(file, '<svg><title>Pellucid Labs</title></svg>');
      expect(findProductLogo(dir)).toBe(file);
      expect(logoTitle(file)).toBe('Pellucid Labs');
      expect(loadLogo(file)).toEqual({ mime: 'image/svg+xml', base64: Buffer.from('<svg><title>Pellucid Labs</title></svg>').toString('base64') });
    });

    it('skips node_modules and uses the configured logo first', () => {
      fs.mkdirSync(path.join(dir, 'node_modules', 'app'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'node_modules', 'app', 'icon.svg'), '<svg/>');
      expect(findProductLogo(dir)).toBeUndefined();

      fs.writeFileSync(path.join(dir, 'brand.png'), 'png');
      expect(findProductLogo(dir, 'brand.png')).toBe(path.join(dir, 'brand.png'));
      expect(findProductLogo(dir, 'missing.png')).toBeUndefined();
    });
  });

  describe('helpers', () => {
    it('builds the AWS console link', () => {
      expect(secretConsoleUrl('my app', 'eu-west-1'))
        .toBe('https://eu-west-1.console.aws.amazon.com/secretsmanager/secret?name=my%20app&region=eu-west-1');
    });

    it('escapes the five HTML special characters', () => {
      expect(escapeHtml(`<a href="x" title='y'>&</a>`))
        .toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
    });
  });
});
