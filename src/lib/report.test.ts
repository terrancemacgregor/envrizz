import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildReport, renderReport, escapeHtml, secretConsoleUrl,
  findProductLogo, loadLogo, logoTitle, ReportInput,
} from './report';
import { EnvData } from './env-parser';

function input(overrides: Partial<ReportInput> = {}): ReportInput {
  return {
    title: 'Catfish',
    secretName: 'catfish',
    region: 'us-east-1',
    generatedAt: new Date('2026-12-09T12:00:00Z'),
    awsData: {
      '.env.dev.PORT': '3000',
      '.env.dev.DATABASE_URL': 'postgres://dev-secret-value',
      '.env.dev.FLAGS': '',
      '.env.staging.PORT': '3000',
      '.env.staging.DATABASE_URL': 'postgres://staging-secret-value',
      '.env.prod.PORT': '8080',
      '.env.prod.DATABASE_URL': 'postgres://dev-secret-value',
    },
    ...overrides,
  };
}

const singleAws = {
  '.env.local.API_URL': 'https://api',
  '.env.local.PORT': '3000',
  '.env.local.TOKEN': 'aws-token-value',
  '.env.local.EMPTY': '',
};

describe('report', () => {
  describe('several files', () => {
    it('lists files sorted and keys with gaps first', () => {
      const data = buildReport(input());
      expect(data.files).toEqual(['.env.dev', '.env.prod', '.env.staging']);
      expect(data.single).toBeUndefined();
      expect(data.multi!.rows.map(r => r.key)).toEqual(['FLAGS', 'DATABASE_URL', 'PORT']);
    });

    it('describes each key in plain words that name the files', () => {
      const rows = Object.fromEntries(buildReport(input()).multi!.rows.map(r => [r.key, r.meaning]));
      expect(rows.FLAGS).toBe('Missing from .env.prod and .env.staging');
      expect(rows.DATABASE_URL).toBe('.env.dev and .env.prod match, .env.staging is different');
      expect(rows.PORT).toBe('.env.dev and .env.staging match, .env.prod is different');
    });

    it('says when every file has the same value or its own value', () => {
      const same = buildReport(input({ awsData: { '.env.a.X': '1', '.env.b.X': '1' } }));
      expect(same.multi!.rows[0].meaning).toBe('Same value in all 2 files');
      const own = buildReport(input({ awsData: { '.env.a.X': '1', '.env.b.X': '2' } }));
      expect(own.multi!.rows[0].meaning).toBe('Each file has its own value');
      const empty = buildReport(input({ awsData: { '.env.a.X': '', '.env.b.X': '2' } }));
      expect(empty.multi!.rows[0].meaning).toBe('Empty in .env.a');
    });

    it('shows whether each key is in .env.example', () => {
      const data = buildReport(input({ example: { PORT: '' } }));
      const rows = Object.fromEntries(data.multi!.rows.map(r => [r.key, r.example]));
      expect(rows).toEqual({ FLAGS: 'not-listed', DATABASE_URL: 'not-listed', PORT: 'listed' });
      expect(buildReport(input()).multi!.rows[0].example).toBe('no-file');
    });
  });

  describe('one file', () => {
    it('compares AWS with this machine and lists problems first', () => {
      const data = buildReport(input({
        awsData: singleAws,
        localFiles: new Map<string, EnvData>([
          ['.env.local', { API_URL: 'https://api', TOKEN: 'changed', NEW_KEY: 'x', EMPTY: '' }],
        ]),
      }));
      expect(data.multi).toBeUndefined();
      const rows = data.single!.rows.map(r => [r.key, r.aws, r.local]);
      expect(rows).toEqual([
        ['NEW_KEY', 'absent', 'only-local'],
        ['PORT', 'set', 'not-local'],
        ['TOKEN', 'set', 'differs'],
        ['API_URL', 'set', 'matches'],
        ['EMPTY', 'empty', 'matches'],
      ]);
    });

    it('tells the user which command fixes each problem', () => {
      const data = buildReport(input({
        awsData: singleAws,
        localFiles: new Map<string, EnvData>([['.env.local', { API_URL: 'https://api', NEW_KEY: 'x' }]]),
      }));
      const fixes = data.single!.fixes.join('\n');
      expect(fixes).toContain('NEW_KEY is only on your machine. Run envrizz push');
      expect(fixes).toContain('EMPTY, PORT and TOKEN are in AWS but not on your machine');
      expect(fixes).toContain('There is no .env.example');
    });

    it('says when the file is not on this machine', () => {
      const data = buildReport(input({ awsData: singleAws, localFiles: new Map() }));
      expect(data.single!.rows.every(r => r.local === 'no-file')).toBe(true);
      expect(data.single!.fixes).toContain('There is no .env.local in this folder. Run envrizz pull to create it.');
    });

    it('has no fixes when everything lines up', () => {
      const local = { API_URL: 'https://api', PORT: '3000', TOKEN: 'aws-token-value', EMPTY: '' };
      const data = buildReport(input({
        awsData: singleAws,
        localFiles: new Map<string, EnvData>([['.env.local', local]]),
        example: { API_URL: '', PORT: '', TOKEN: '', EMPTY: '' },
      }));
      expect(data.single!.fixes).toEqual([]);
    });
  });

  describe('files list', () => {
    it('lists every env file and where it lives', () => {
      const data = buildReport(input({
        awsData: singleAws,
        localFiles: new Map<string, EnvData>([['.env.local', {}], ['.env.test', {}]]),
      }));
      expect(data.fileList).toEqual([
        { file: '.env.local', onMachine: true, inAws: true, isExample: false },
        { file: '.env.test', onMachine: true, inAws: false, isExample: false },
        { file: '.env.example', onMachine: false, inAws: false, isExample: true },
      ]);
      const html = renderReport(data);
      expect(html).toContain('<h2>Files</h2>');
      expect(html).toContain('No, run <code>envrizz push</code> to store it');
    });
  });

  describe('renderReport', () => {
    it('never writes a value into the HTML', () => {
      const html = renderReport(buildReport(input({
        awsData: singleAws,
        localFiles: new Map<string, EnvData>([['.env.local', { TOKEN: 'local-only-secret' }]]),
      })));
      expect(html).not.toContain('aws-token-value');
      expect(html).not.toContain('local-only-secret');
      expect(html).not.toContain('https://api');
      expect(html).toContain('TOKEN');

      const multi = renderReport(buildReport(input()));
      expect(multi).not.toContain('dev-secret-value');
      expect(multi).not.toContain('staging-secret-value');
      expect(multi).not.toContain('8080');
    });

    it('uses the product title, a plain AWS link, and light mode only', () => {
      const html = renderReport(buildReport(input()));
      expect(html).toContain('<h1>Catfish</h1>');
      expect(html).toContain('<p>Secrets report</p>');
      expect(html).toContain('class="aws-link" href="https://us-east-1.console.aws.amazon.com/secretsmanager/secret?name=catfish&amp;region=us-east-1"');
      expect(html).not.toContain('prefers-color-scheme');
      expect(html).not.toContain('<script');
    });

    it('embeds the logo when there is one', () => {
      const html = renderReport(buildReport(input({ logo: { mime: 'image/svg+xml', base64: 'PHN2Zz4=' } })));
      expect(html).toContain('src="data:image/svg+xml;base64,PHN2Zz4="');
    });

    it('escapes key names, file names, and the title', () => {
      const html = renderReport(buildReport(input({
        title: '<img src=x onerror=alert(1)>',
        awsData: { '.env.dev.<script>alert(1)</script>': 'x' },
      })));
      expect(html).not.toContain('<script>alert(1)</script>');
      expect(html).not.toContain('<img src=x');
      expect(html).toContain('&lt;script&gt;');
    });

    it('explains an empty secret', () => {
      const html = renderReport(buildReport(input({ awsData: {} })));
      expect(html).toContain('This secret has no keys in it yet');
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
