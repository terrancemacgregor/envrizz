import * as fs from 'fs';
import * as path from 'path';
import { EnvData, EnvParser } from './env-parser';

export interface ReportLogo {
  mime: string;
  base64: string;
}

export interface ReportInput {
  title: string;
  logo?: ReportLogo;
  secretName: string;
  region: string;
  generatedAt: Date;
  lastChanged?: Date;
  awsData: Record<string, string>;
  // This folder's .env files, keyed by file name; values stay in memory
  localFiles?: Map<string, EnvData>;
  // This folder's .env.example, if it has one
  example?: EnvData;
}

export type AwsState = 'set' | 'empty' | 'absent';
export type LocalState = 'matches' | 'differs' | 'only-local' | 'not-local' | 'no-file';
export type ExampleState = 'listed' | 'not-listed' | 'no-file';

export interface SingleRow {
  key: string;
  aws: AwsState;
  local: LocalState;
  example: ExampleState;
  attention: boolean;
}

export interface MultiRow {
  key: string;
  cells: AwsState[];
  example: ExampleState;
  meaning: string;
  attention: boolean;
}

export interface FileEntry {
  file: string;
  onMachine: boolean;
  inAws: boolean;
  isExample: boolean;
}

export interface ReportData {
  title: string;
  logo?: ReportLogo;
  secretName: string;
  region: string;
  consoleUrl: string;
  generatedAt: Date;
  lastChanged?: Date;
  files: string[];
  // Every env file for the project, wherever it lives
  fileList: FileEntry[];
  single?: { file: string; rows: SingleRow[]; fixes: string[] };
  multi?: { rows: MultiRow[] };
}

export function secretConsoleUrl(secretName: string, region: string): string {
  return `https://${region}.console.aws.amazon.com/secretsmanager/secret?name=${encodeURIComponent(secretName)}&region=${encodeURIComponent(region)}`;
}

function awsState(data: EnvData | undefined, key: string): AwsState {
  if (!data || !(key in data)) return 'absent';
  return data[key] === '' ? 'empty' : 'set';
}

function exampleState(example: EnvData | undefined, key: string): ExampleState {
  if (!example) return 'no-file';
  return key in example ? 'listed' : 'not-listed';
}

function listFiles(files: string[]): string {
  if (files.length <= 1) return files.join('');
  return `${files.slice(0, -1).join(', ')} and ${files[files.length - 1]}`;
}

// One plain sentence per key, naming the files, so nobody has to decode a status word
function describeRow(files: string[], cells: AwsState[], values: (string | undefined)[]): string {
  const missing = files.filter((_, i) => cells[i] === 'absent');
  if (missing.length > 0) {
    return `Missing from ${listFiles(missing)}`;
  }

  const empty = files.filter((_, i) => cells[i] === 'empty');
  if (empty.length === files.length) {
    return `Empty in all ${files.length} files`;
  }

  const parts: string[] = [];
  if (empty.length > 0) {
    parts.push(`Empty in ${listFiles(empty)}`);
  }

  const groups = new Map<string, string[]>();
  files.forEach((file, i) => {
    if (cells[i] !== 'set') return;
    const value = values[i]!;
    groups.set(value, [...(groups.get(value) || []), file]);
  });
  const setFiles = [...groups.values()].flat();

  if (groups.size === 1 && empty.length === 0) {
    parts.push(`Same value in all ${files.length} files`);
  } else if (groups.size === setFiles.length) {
    if (setFiles.length > 1) parts.push('Each file has its own value');
  } else {
    const shared = [...groups.values()].filter(g => g.length > 1);
    const alone = [...groups.values()].filter(g => g.length === 1).flat();
    const sentence = shared.map(g => `${listFiles(g)} match`).join('; ');
    const rest = alone.length === 0 ? '' : `, ${listFiles(alone)} ${alone.length === 1 ? 'is' : 'are'} different`;
    parts.push(sentence + rest);
  }

  return parts.join('; ');
}

function buildSingle(input: ReportInput, file: string, remote: EnvData): ReportData['single'] {
  const local = input.localFiles?.get(file);
  const keys = [...new Set([...Object.keys(remote), ...Object.keys(local || {})])];

  const rows: SingleRow[] = keys.map(key => {
    const aws = awsState(remote, key);
    let localState: LocalState;
    if (!local) localState = 'no-file';
    else if (!(key in local)) localState = 'not-local';
    else if (aws === 'absent') localState = 'only-local';
    else localState = local[key] === remote[key] ? 'matches' : 'differs';

    return {
      key,
      aws,
      local: localState,
      example: exampleState(input.example, key),
      attention: localState === 'differs' || localState === 'only-local' || localState === 'not-local',
    };
  });

  // Rows that need something done go first, then alphabetical
  rows.sort((a, b) => Number(b.attention) - Number(a.attention) || a.key.localeCompare(b.key));

  const named = (state: LocalState) => rows.filter(r => r.local === state).map(r => r.key);
  const fixes: string[] = [];
  const onlyLocal = named('only-local');
  const differs = named('differs');
  const notLocal = named('not-local');
  if (onlyLocal.length) {
    fixes.push(`${listFiles(onlyLocal)} ${onlyLocal.length === 1 ? 'is' : 'are'} only on your machine. Run envrizz push to send ${onlyLocal.length === 1 ? 'it' : 'them'} to AWS.`);
  }
  if (differs.length) {
    fixes.push(`${listFiles(differs)} ${differs.length === 1 ? 'has' : 'have'} a different value on your machine. Run envrizz push to send yours to AWS, or envrizz pull --overwrite to take the AWS copy.`);
  }
  if (notLocal.length) {
    fixes.push(`${listFiles(notLocal)} ${notLocal.length === 1 ? 'is' : 'are'} in AWS but not on your machine. Run envrizz pull --overwrite to get ${notLocal.length === 1 ? 'it' : 'them'}.`);
  }
  if (!local) {
    fixes.push(`There is no ${file} in this folder. Run envrizz pull to create it.`);
  }
  if (!input.example) {
    fixes.push('There is no .env.example. Run envrizz generate-example to create one new developers can copy.');
  } else if (rows.some(r => r.example === 'not-listed')) {
    fixes.push('Some keys are not in .env.example. Run envrizz generate-example to add them.');
  }

  return { file, rows, fixes };
}

function buildMulti(input: ReportInput, files: string[], remote: Map<string, EnvData>): ReportData['multi'] {
  const keys = new Set<string>();
  for (const data of remote.values()) Object.keys(data).forEach(k => keys.add(k));

  const rows: MultiRow[] = [...keys].map(key => {
    const cells = files.map(f => awsState(remote.get(f), key));
    const values = files.map(f => remote.get(f)![key]);
    return {
      key,
      cells,
      example: exampleState(input.example, key),
      meaning: describeRow(files, cells, values),
      attention: cells.includes('absent'),
    };
  });

  rows.sort((a, b) => Number(b.attention) - Number(a.attention) || a.key.localeCompare(b.key));
  return { rows };
}

function buildFileList(awsFiles: string[], input: ReportInput): FileEntry[] {
  const localNames = [...(input.localFiles?.keys() || [])];
  const names = [...new Set([...awsFiles, ...localNames])].sort();
  const list: FileEntry[] = names.map(file => ({
    file,
    onMachine: localNames.includes(file),
    inAws: awsFiles.includes(file),
    isExample: false,
  }));
  list.push({ file: '.env.example', onMachine: input.example !== undefined, inAws: false, isExample: true });
  return list;
}

export function buildReport(input: ReportInput): ReportData {
  const remote = new EnvParser().parseFromAWS(input.awsData);
  const files = [...remote.keys()].sort();

  const data: ReportData = {
    title: input.title,
    logo: input.logo,
    secretName: input.secretName,
    region: input.region,
    consoleUrl: secretConsoleUrl(input.secretName, input.region),
    generatedAt: input.generatedAt,
    lastChanged: input.lastChanged,
    files,
    fileList: buildFileList(files, input),
  };

  if (files.length === 1) {
    data.single = buildSingle(input, files[0], remote.get(files[0])!);
  } else if (files.length > 1) {
    data.multi = buildMulti(input, files, remote);
  }

  return data;
}

// ── Product logo ────────────────────────────────────────────────────

const LOGO_CANDIDATES = [
  'app/icon.svg', 'src/app/icon.svg', 'public/logo.svg', 'public/icon.svg',
  'public/favicon.svg', 'logo.svg', 'icon.svg', 'app/icon.png', 'src/app/icon.png',
  'public/logo.png', 'public/icon.png', 'logo.png',
];

const LOGO_MIME: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

const MAX_LOGO_BYTES = 512 * 1024;

// The product's own logo, from envrizz.json or the usual app locations here and one folder down
export function findProductLogo(root: string, configured?: string): string | undefined {
  if (configured) {
    const file = path.resolve(root, configured);
    return fs.existsSync(file) ? file : undefined;
  }

  const bases = [root];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
      bases.push(path.join(root, entry.name));
    }
  }

  for (const base of bases) {
    for (const candidate of LOGO_CANDIDATES) {
      const file = path.join(base, candidate);
      if (fs.existsSync(file)) return file;
    }
  }
  return undefined;
}

export function loadLogo(file: string): ReportLogo | undefined {
  const mime = LOGO_MIME[path.extname(file).toLowerCase()];
  if (!mime || fs.statSync(file).size > MAX_LOGO_BYTES) return undefined;
  return { mime, base64: fs.readFileSync(file).toString('base64') };
}

// An SVG often carries the product name in its <title>
export function logoTitle(file: string): string | undefined {
  if (path.extname(file).toLowerCase() !== '.svg') return undefined;
  const match = fs.readFileSync(file, 'utf-8').match(/<title>([^<]{1,80})<\/title>/);
  return match ? match[1].trim() : undefined;
}

// ── HTML rendering ─────────────────────────────────────────────────

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Lucide icons (https://lucide.dev), inlined so the report makes no outside requests
const ICONS: Record<string, string> = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  notEqual: '<path d="M5 9h14"/><path d="M5 15h14"/><path d="M19 5 5 19"/>',
  laptop: '<path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
};

function icon(name: string, css: string): string {
  return `<svg class="icon ${css}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

function formatDate(date: Date): string {
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

const AWS_CELL: Record<AwsState, string> = {
  set: '<span class="state"><span class="dot dot-set"></span>Set</span>',
  empty: '<span class="state"><span class="dot dot-empty"></span>Empty</span>',
  absent: '<span class="state"><span class="dot dot-missing"></span>Not in AWS</span>',
};

const LOCAL_CELL: Record<LocalState, string> = {
  'matches': `<span class="state">${icon('check', 'ok')}Matches AWS</span>`,
  'differs': `<span class="state">${icon('notEqual', 'diff')}Different value</span>`,
  'only-local': `<span class="state">${icon('laptop', 'warn')}Only here, not pushed</span>`,
  'not-local': `<span class="state">${icon('cloud', 'warn')}Not on your machine</span>`,
  'no-file': '<span class="state dim">No local file</span>',
};

const EXAMPLE_CELL: Record<ExampleState, string> = {
  'listed': '<span class="state">Listed</span>',
  'not-listed': '<span class="state warn-text">Not listed</span>',
  'no-file': '<span class="state dim">No example file</span>',
};

const MATRIX_TAG: Record<AwsState, string> = {
  set: '<span class="tag tag-set">Set</span>',
  empty: '<span class="tag tag-empty">Empty</span>',
  absent: '<span class="tag tag-missing">Missing</span>',
};

const EXAMPLE_TAG: Record<ExampleState, string> = {
  'listed': '<span class="tag tag-set">Listed</span>',
  'not-listed': '<span class="tag tag-missing">Missing</span>',
  'no-file': '<span class="tag tag-na">No file</span>',
};

function renderFiles(list: FileEntry[]): string {
  const rows = list.map(f => {
    let machine: string;
    let aws: string;
    if (f.isExample) {
      machine = f.onMachine ? `<span class="state">${icon('check', 'ok')}Yes</span>` : '<span class="state warn-text">No</span>';
      aws = '<span class="state dim">Never stored in AWS. It is the template new developers copy</span>';
    } else {
      machine = f.onMachine
        ? `<span class="state">${icon('check', 'ok')}Yes</span>`
        : `<span class="state">${icon('cloud', 'warn')}No, run <code>envrizz pull</code> to get it</span>`;
      aws = f.inAws
        ? `<span class="state">${icon('check', 'ok')}Yes</span>`
        : `<span class="state">${icon('laptop', 'warn')}No, run <code>envrizz push</code> to store it</span>`;
    }
    const attention = !f.isExample && f.onMachine !== f.inAws;
    return `<tr${attention ? ' class="attention"' : ''}><td class="key"><code>${escapeHtml(f.file)}</code></td><td>${machine}</td><td>${aws}</td></tr>`;
  }).join('\n');

  return `<section class="card">
  <h2>Files</h2>
  <p class="sub">Every env file for this project, and where it is.</p>
  <table class="keys">
    <thead><tr><th>File</th><th>On your machine</th><th>In AWS</th></tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
</section>`;
}

function renderSingle(single: NonNullable<ReportData['single']>): string {
  const rows = single.rows.map(r => {
    const css = r.local === 'differs' ? ' class="attention-serious"' : r.attention ? ' class="attention"' : '';
    return `<tr${css}><td class="key"><code>${escapeHtml(r.key)}</code></td>` +
      `<td>${AWS_CELL[r.aws]}</td><td>${LOCAL_CELL[r.local]}</td><td>${EXAMPLE_CELL[r.example]}</td></tr>`;
  }).join('\n');

  const fixes = single.fixes
    .map(f => `<p>${escapeHtml(f).replace(/envrizz [a-z-]+( --overwrite)?/g, m => `<code>${m}</code>`)}</p>`)
    .join('\n');
  const callout = single.fixes.length === 0 ? '' : `<div class="callout">${icon('info', '')}<div>
${single.rows.some(r => r.attention) ? '<p>Keys that need attention are listed first.</p>' : ''}
${fixes}
</div></div>`;

  return `<section class="card">
  <h2><code>${escapeHtml(single.file)}</code></h2>
  <p class="sub">The one file stored in AWS, key by key, compared with the copy on your machine.</p>
  <table class="keys">
    <thead><tr><th>Key</th><th>In AWS</th><th>On your machine</th><th>In .env.example</th></tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
  ${callout}
</section>`;
}

function renderMulti(files: string[], multi: NonNullable<ReportData['multi']>): string {
  const head = files.map(f => `<th class="file">${escapeHtml(f)}</th>`).join('');
  const rows = multi.rows.map(r =>
    `<tr><td class="key"><code>${escapeHtml(r.key)}</code></td>` +
    r.cells.map(c => `<td>${MATRIX_TAG[c]}</td>`).join('') +
    `<td>${EXAMPLE_TAG[r.example]}</td>` +
    `<td class="meaning${r.attention ? ' warn' : ''}">${escapeHtml(r.meaning)}</td></tr>`
  ).join('\n');

  return `<section class="card">
  <h2>Keys by file</h2>
  <p class="sub">Each row is a key. Each column is a file stored in AWS, plus your <code>.env.example</code>.</p>
  <table class="matrix">
    <thead><tr><th class="keycol">Key</th>${head}<th class="file">.env.example</th><th class="keycol">What this means</th></tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
  <div class="legend">
    <span><span class="tag tag-set">Set</span>Has a value</span>
    <span><span class="tag tag-empty">Empty</span>Listed with no value</span>
    <span><span class="tag tag-missing">Missing</span>Not in that file</span>
  </div>
</section>`;
}

const STYLES = `
:root {
  color-scheme: light;
  --bg: #f7f6f4;
  --surface: #ffffff;
  --surface-2: #f4f3f1;
  --border: #e7e5e1;
  --text-primary: #0b0b0b;
  --text-secondary: #52514e;
  --text-muted: #6b6a66;
  --brand: #bb3489;
  --brand-soft: #f9e6f1;
  --link: #1a5fd0;
  --good: #0ca30c;
  --warning: #fab219;
  --warning-soft: #fff4dc;
  --serious: #ec835a;
  --neutral: #8a8984;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text-primary); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
code, .mono { font-family: "SF Mono", Menlo, Consolas, monospace; font-size: 13px; }
.icon { flex: none; vertical-align: -2px; }
.page { max-width: 1080px; margin: 0 auto; padding: 32px 24px 56px; }
header { display: flex; align-items: center; gap: 16px; padding-bottom: 20px; border-bottom: 3px solid var(--brand); margin-bottom: 18px; }
header .logo { width: 48px; height: 48px; flex: none; object-fit: contain; }
header .titles { flex: 1; }
header h1 { margin: 0; font-size: 26px; font-weight: 750; letter-spacing: -0.01em; }
header p { margin: 0; color: var(--text-secondary); font-size: 15px; }
.aws-link { color: var(--link); text-decoration: underline; font-size: 15px; }
.aws-link:hover { color: #0f4aa8; }
.meta { display: flex; flex-wrap: wrap; gap: 6px 22px; color: var(--text-secondary); font-size: 13px; margin-bottom: 22px; }
.meta strong { color: var(--text-primary); font-weight: 600; }
section.card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 22px 24px; margin-bottom: 20px; }
section.card h2 { margin: 0 0 2px; font-size: 18px; }
section.card h2 code { font-size: 17px; }
section.card .sub { margin: 0 0 16px; color: var(--text-secondary); font-size: 14px; }
.note { color: var(--text-secondary); margin: 0; }
table.keys { width: 100%; border-collapse: collapse; }
table.keys th, table.keys td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: middle; }
table.keys thead th { font-size: 12px; font-weight: 600; color: var(--text-secondary); text-transform: uppercase; letter-spacing: .04em; border-bottom: 2px solid var(--border); }
table.keys tbody tr:hover, table.matrix tbody tr:hover { background: var(--surface-2); }
table.keys td.key code, table.matrix td.key code { font-weight: 600; }
tr.attention td.key { box-shadow: inset 3px 0 0 var(--warning); }
tr.attention-serious td.key { box-shadow: inset 3px 0 0 var(--serious); }
.state { display: inline-flex; align-items: center; gap: 7px; font-size: 14px; white-space: nowrap; }
.dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; flex: none; }
.dot-set { background: var(--brand); }
.dot-empty { background: transparent; border: 2px solid var(--neutral); }
.dot-missing { background: transparent; border: 2px dashed var(--warning); }
.icon.ok { color: var(--good); }
.icon.diff { color: var(--serious); }
.icon.warn { color: #b07800; }
.state.dim { color: var(--text-muted); }
.state.warn-text { color: #8a5d00; }
.callout { display: flex; gap: 12px; align-items: flex-start; background: var(--brand-soft); border-radius: 10px; padding: 12px 16px; margin-top: 16px; font-size: 14px; }
.callout .icon { color: var(--brand); margin-top: 2px; }
.callout p { margin: 0 0 4px; }
.callout p:last-child { margin-bottom: 0; }
.callout code { background: #fff; border-radius: 4px; padding: 1px 6px; }
.state code { background: var(--surface-2); border-radius: 4px; padding: 1px 6px; }
table.matrix { width: 100%; border-collapse: collapse; }
table.matrix th, table.matrix td { padding: 9px 10px; border-bottom: 1px solid var(--border); text-align: center; vertical-align: middle; }
table.matrix thead th { font-size: 12px; font-weight: 600; color: var(--text-secondary); border-bottom: 2px solid var(--border); }
table.matrix thead th.file { font-family: "SF Mono", Menlo, Consolas, monospace; }
table.matrix th.keycol, table.matrix td.key { text-align: left; }
table.matrix td.meaning { text-align: left; color: var(--text-secondary); font-size: 14px; }
table.matrix td.meaning.warn { color: var(--text-primary); box-shadow: inset 3px 0 0 var(--warning); }
.tag { display: inline-block; min-width: 64px; border-radius: 6px; padding: 3px 8px; font-size: 12px; font-weight: 600; }
.tag-set { background: var(--brand); color: #fff; }
.tag-missing { background: var(--warning-soft); border: 1.5px dashed var(--warning); color: var(--text-primary); }
.tag-empty { background: repeating-linear-gradient(45deg, var(--surface-2) 0 6px, #d9d7d2 6px 8px); color: var(--text-secondary); }
.tag-na { color: var(--text-muted); font-weight: 500; }
.legend { display: flex; gap: 8px 20px; flex-wrap: wrap; margin-top: 14px; font-size: 13px; color: var(--text-secondary); }
.legend span { display: inline-flex; align-items: center; gap: 8px; }
`;

export function renderReport(data: ReportData): string {
  const logo = data.logo
    ? `<img class="logo" src="data:${data.logo.mime};base64,${data.logo.base64}" alt="${escapeHtml(data.title)} logo">`
    : '';
  const lastChanged = data.lastChanged
    ? `<span>Last changed in AWS <strong>${escapeHtml(formatDate(data.lastChanged))}</strong></span>`
    : '';

  let body = renderFiles(data.fileList);
  if (data.single) body += renderSingle(data.single);
  else if (data.multi) body += renderMulti(data.files, data.multi);
  else body += '<section class="card"><p class="note">This secret has no keys in it yet. Run <code>envrizz push</code> to fill it.</p></section>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(data.title)} - Secrets report</title>
<style>${STYLES}</style>
</head>
<body>
<div class="page">
<header>
  ${logo}
  <div class="titles">
    <h1>${escapeHtml(data.title)}</h1>
    <p>Secrets report</p>
  </div>
  <a class="aws-link" href="${escapeHtml(data.consoleUrl)}" target="_blank" rel="noopener">Open in AWS</a>
</header>
<div class="meta">
  <span>Secret <strong class="mono">${escapeHtml(data.secretName)}</strong></span>
  <span>Region <strong>${escapeHtml(data.region)}</strong></span>
  ${lastChanged}
  <span>Report made <strong>${escapeHtml(formatDate(data.generatedAt))}</strong></span>
</div>
${body}
</div>
</body>
</html>
`;
}
