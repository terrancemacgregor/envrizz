import { buildReport, renderReport, escapeHtml, ReportInput } from './report';
import { EnvData } from './env-parser';

function input(overrides: Partial<ReportInput> = {}): ReportInput {
  return {
    secretName: 'catfish',
    region: 'us-east-1',
    version: '9.9.9',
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

describe('report', () => {
  describe('buildReport', () => {
    it('lists files and keys in sorted order', () => {
      const data = buildReport(input());
      expect(data.files).toEqual(['.env.dev', '.env.prod', '.env.staging']);
      expect(data.rows.map(r => r.key)).toEqual(['DATABASE_URL', 'FLAGS', 'PORT']);
    });

    it('gives matching values the same letter within a row', () => {
      const data = buildReport(input());
      const db = data.rows.find(r => r.key === 'DATABASE_URL')!;
      expect(db.cells.map(c => c.group)).toEqual(['A', 'A', 'B']);
      expect(db.status).toBe('differs');
    });

    it('marks missing and empty keys', () => {
      const data = buildReport(input());
      const flags = data.rows.find(r => r.key === 'FLAGS')!;
      expect(flags.cells.map(c => c.state)).toEqual(['empty', 'missing', 'missing']);
      expect(flags.status).toBe('gaps');
    });

    it('marks a key with one value everywhere as same', () => {
      const data = buildReport(input({
        awsData: { '.env.dev.REGION': 'us-east-1', '.env.prod.REGION': 'us-east-1' },
      }));
      expect(data.rows[0].status).toBe('same');
    });

    it('counts the stat tiles', () => {
      const data = buildReport(input());
      expect(data.stats).toEqual({ files: 3, keys: 3, inEveryFile: 2, gaps: 2, differs: 2 });
      expect(data.keysPerFile).toEqual([
        { file: '.env.dev', count: 3 },
        { file: '.env.prod', count: 2 },
        { file: '.env.staging', count: 2 },
      ]);
    });

    it('skips the machine comparison when no local files are given', () => {
      expect(buildReport(input()).drift).toBeUndefined();
    });

    it('compares local files against AWS', () => {
      const data = buildReport(input({
        localFiles: new Map<string, EnvData>([
          ['.env.dev', { PORT: '3000', DATABASE_URL: 'changed', FLAGS: '', NEW_KEY: 'x' }],
          ['.env.test', { PORT: '4000' }],
        ]),
      }));
      const byFile = Object.fromEntries(data.drift!.map(d => [d.file, d]));
      expect(byFile['.env.dev']).toMatchObject({ matches: 2, differs: 1, onlyAws: 0, onlyLocal: 1, inAws: true, onLocal: true });
      expect(byFile['.env.prod']).toMatchObject({ matches: 0, onlyAws: 2, onLocal: false });
      expect(byFile['.env.test']).toMatchObject({ onlyLocal: 1, inAws: false });
    });
  });

  describe('renderReport', () => {
    it('never writes a value into the HTML', () => {
      const html = renderReport(buildReport(input({
        localFiles: new Map([['.env.dev', { PORT: '3000', DATABASE_URL: 'local-only-secret' }]]),
      })));
      expect(html).not.toContain('dev-secret-value');
      expect(html).not.toContain('staging-secret-value');
      expect(html).not.toContain('local-only-secret');
      expect(html).not.toContain('8080');
      expect(html).toContain('DATABASE_URL');
    });

    it('escapes key and file names from AWS', () => {
      const html = renderReport(buildReport(input({
        secretName: '<img src=x onerror=alert(1)>',
        awsData: { '.env.dev.<script>alert(1)</script>': 'x' },
      })));
      expect(html).not.toContain('<script>alert(1)</script>');
      expect(html).not.toContain('<img src=x');
      expect(html).toContain('&lt;script&gt;');
    });

    it('explains an empty secret instead of drawing an empty grid', () => {
      const html = renderReport(buildReport(input({ awsData: {} })));
      expect(html).toContain('This secret has no keys in it yet');
    });

    it('tells the user how to compare when there are no local files', () => {
      const html = renderReport(buildReport(input({ localFiles: new Map() })));
      expect(html).toContain('nothing to compare against AWS');
    });
  });

  describe('escapeHtml', () => {
    it('escapes the five HTML special characters', () => {
      expect(escapeHtml(`<a href="x" title='y'>&</a>`))
        .toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
    });
  });
});
