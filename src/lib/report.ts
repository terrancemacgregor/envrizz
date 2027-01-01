import * as fs from 'fs';
import * as path from 'path';
import { EnvData, EnvParser } from './env-parser';
import { secretConsoleUrl } from './aws-secrets';
import { commonKeys, renderExample } from './example';

export interface ReportLogo {
  mime: string;
  base64: string;
}

export interface ReportInput {
  title: string;
  logo?: ReportLogo;
  secretName: string;
  // Where the variables are kept, when it is not Secrets Manager
  storeLabel?: string;
  consoleUrl?: string;
  region: string;
  generatedAt: Date;
  lastChanged?: Date;
  awsData: Record<string, string>;
  // This folder's .env files, keyed by file name; values stay in memory
  localFiles?: Map<string, EnvData>;
  // This folder's .env.example, if it has one
  example?: EnvData;
  // Key descriptions from envrizz.json, used for the .env.example preview
  comments?: Record<string, string>;
}

export interface FileEntry {
  file: string;
  onMachine: boolean;
  inAws: boolean;
  keyCount: number;
}

// How one key in a file compares with the AWS copy of that file
export type AwsCompare = 'matches' | 'differs' | 'not-in-aws' | 'not-on-machine';
// How one key in a file compares with another env file
export type OtherCompare = 'same' | 'different' | 'missing';

export interface CheckRow {
  key: string;
  // Only when the file is both on this machine and in AWS
  aws?: AwsCompare;
  others: OtherCompare[];
  attention: boolean;
}

export type GradeLetter = 'A' | 'B' | 'C' | 'D' | 'F';

export interface Grade {
  letter: GradeLetter;
  // Keys that match AWS and that every other env file also has
  inSync: number;
  total: number;
  summary: string;
}

export interface FileCheck {
  file: string;
  onMachine: boolean;
  inAws: boolean;
  others: string[];
  rows: CheckRow[];
  fixes: string[];
  grade: Grade;
}

export interface VariableRow {
  key: string;
  // One entry per file, in the order of its VariableSet's files
  present: boolean[];
  inExample?: boolean;
}

// Which files have which variable names, on one side: this machine or AWS
export interface VariableSet {
  files: string[];
  rows: VariableRow[];
}

export interface ExampleInfo {
  exists: boolean;
  keyCount: number;
  // Keys every env file has that .env.example does not list
  missing: string[];
  // Keys .env.example lists that no env file has
  extra: string[];
  sourceFiles: string[];
  preview: string;
}

export interface ReportData {
  title: string;
  logo?: ReportLogo;
  secretName: string;
  storeLabel: string;
  region: string;
  consoleUrl: string;
  generatedAt: Date;
  lastChanged?: Date;
  files: FileEntry[];
  checks: FileCheck[];
  variables: { local: VariableSet; aws: VariableSet };
  example: ExampleInfo;
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function isAre(names: string[]): string {
  return names.length === 1 ? 'is' : 'are';
}

function letterFor(percent: number): GradeLetter {
  if (percent >= 100) return 'A';
  if (percent >= 85) return 'B';
  if (percent >= 70) return 'C';
  if (percent >= 50) return 'D';
  return 'F';
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function gradeCheck(rows: CheckRow[], onMachine: boolean, inAws: boolean): Grade {
  const total = rows.length;
  if (onMachine && !inAws) {
    return {
      letter: total === 0 ? 'A' : 'F', inSync: 0, total,
      summary: `Not stored in AWS yet, so none of its ${plural(total, 'key is', 'keys are')} backed up.`,
    };
  }

  // A file only in AWS is backed up; it is graded on matching the other files
  const awsOk = (r: CheckRow) => r.aws === undefined || r.aws === 'matches';
  const inSync = rows.filter(r => awsOk(r) && !r.others.includes('missing')).length;
  const percent = total === 0 ? 100 : (inSync / total) * 100;

  const issues: string[] = [];
  const count = (state: AwsCompare) => rows.filter(r => r.aws === state).length;
  if (count('not-in-aws')) issues.push(`${plural(count('not-in-aws'), 'is', 'are')} not in AWS`);
  if (count('differs')) issues.push(`${plural(count('differs'), 'has', 'have')} a different value in AWS`);
  if (count('not-on-machine')) issues.push(`${plural(count('not-on-machine'), 'is', 'are')} in AWS but not on your machine`);
  const missingElsewhere = rows.filter(r => r.others.includes('missing')).length;
  if (missingElsewhere) issues.push(`${plural(missingElsewhere, 'is', 'are')} missing from another env file`);

  const head = `${inSync} of ${plural(total, 'key is', 'keys are')} in sync.`;
  return {
    letter: letterFor(percent), inSync, total,
    summary: issues.length ? `${head} Of the rest, ${listNames(issues)}.` : head,
  };
}

function buildCheck(
  file: string,
  local: EnvData | undefined,
  remote: EnvData | undefined,
  others: { file: string; data: EnvData }[],
): FileCheck {
  const keys = [...new Set([...Object.keys(local || {}), ...Object.keys(remote || {})])];
  const both = local !== undefined && remote !== undefined;

  const rows: CheckRow[] = keys.map(key => {
    let aws: AwsCompare | undefined;
    if (both) {
      if (!(key in remote!)) aws = 'not-in-aws';
      else if (!(key in local!)) aws = 'not-on-machine';
      else aws = local![key] === remote![key] ? 'matches' : 'differs';
    }

    // Compare what this machine has, falling back to the AWS copy
    const value = local && key in local ? local[key] : remote![key];
    const otherStates: OtherCompare[] = others.map(o => {
      if (!(key in o.data)) return 'missing';
      return o.data[key] === value ? 'same' : 'different';
    });

    return { key, aws, others: otherStates, attention: aws !== undefined && aws !== 'matches' };
  });

  // AWS problems first, then keys another file is missing, then alphabetical
  const rank = (r: CheckRow) => (r.attention ? 2 : 0) + (r.others.includes('missing') ? 1 : 0);
  rows.sort((a, b) => rank(b) - rank(a) || a.key.localeCompare(b.key));

  const fixes: string[] = [];
  const named = (state: AwsCompare) => rows.filter(r => r.aws === state).map(r => r.key);
  if (!remote) {
    fixes.push(`${file} is not in AWS yet. Run envrizz push to store it.`);
  } else if (!local) {
    fixes.push(`${file} is not on your machine. Run envrizz pull to get it.`);
  } else {
    const notInAws = named('not-in-aws');
    const differs = named('differs');
    const notLocal = named('not-on-machine');
    if (notInAws.length) {
      fixes.push(`${listNames(notInAws)} ${isAre(notInAws)} only on your machine. Run envrizz push to send ${notInAws.length === 1 ? 'it' : 'them'} to AWS.`);
    }
    if (differs.length) {
      fixes.push(`${listNames(differs)} ${differs.length === 1 ? 'has' : 'have'} a different value on your machine. Run envrizz push to send yours to AWS, or envrizz pull --overwrite to take the AWS copy.`);
    }
    if (notLocal.length) {
      fixes.push(`${listNames(notLocal)} ${isAre(notLocal)} in AWS but not on your machine. Run envrizz pull --overwrite to get ${notLocal.length === 1 ? 'it' : 'them'}.`);
    }
  }

  return {
    file,
    onMachine: local !== undefined,
    inAws: remote !== undefined,
    others: others.map(o => o.file),
    rows,
    fixes,
    grade: gradeCheck(rows, local !== undefined, remote !== undefined),
  };
}

function buildExample(input: ReportInput): ExampleInfo {
  const localNames = [...(input.localFiles?.keys() || [])];
  const localData = localNames.map(n => input.localFiles!.get(n)!);
  const keys = commonKeys(localData);
  const allKeys = new Set(localData.flatMap(d => Object.keys(d)));
  const listed = input.example ? Object.keys(input.example) : [];

  return {
    exists: input.example !== undefined,
    keyCount: listed.length,
    missing: input.example ? keys.filter(k => !(k in input.example!)) : [],
    extra: listed.filter(k => !allKeys.has(k)),
    sourceFiles: localNames,
    preview: keys.length ? renderExample(keys, localNames, input.comments || {}, input.generatedAt) : '',
  };
}

export function buildReport(input: ReportInput): ReportData {
  const remote = new EnvParser().parseFromAWS(input.awsData);
  const local = input.localFiles || new Map<string, EnvData>();
  const names = [...new Set([...remote.keys(), ...local.keys()])].sort();

  const files: FileEntry[] = names.map(file => ({
    file,
    onMachine: local.has(file),
    inAws: remote.has(file),
    keyCount: Object.keys(local.get(file) || remote.get(file)!).length,
  }));

  // Each file is compared with what this machine has for the others
  const source = (file: string) => local.get(file) || remote.get(file)!;
  const checks = names.map(file => buildCheck(
    file,
    local.get(file),
    remote.get(file),
    names.filter(n => n !== file).map(n => ({ file: n, data: source(n) })),
  ));

  const variableSet = (side: Map<string, EnvData>, withExample: boolean): VariableSet => {
    const sideFiles = [...side.keys()].sort();
    const keys = [...new Set(sideFiles.flatMap(f => Object.keys(side.get(f)!)))].sort();
    return {
      files: sideFiles,
      rows: keys.map(key => ({
        key,
        present: sideFiles.map(f => key in side.get(f)!),
        inExample: withExample && input.example ? key in input.example : undefined,
      })),
    };
  };
  const variables = { local: variableSet(local, true), aws: variableSet(remote, false) };

  return {
    title: input.title,
    logo: input.logo,
    secretName: input.secretName,
    region: input.region,
    storeLabel: input.storeLabel || 'AWS Secrets Manager',
    consoleUrl: input.consoleUrl || secretConsoleUrl(input.secretName, input.region),
    generatedAt: input.generatedAt,
    lastChanged: input.lastChanged,
    files,
    checks,
    variables,
    example: buildExample(input),
  };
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
  minus: '<path d="M5 12h14"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
};

function icon(name: string, css: string): string {
  return `<svg class="icon ${css}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

function formatDate(date: Date): string {
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

// Command names in a sentence become code, after the sentence is escaped
function withCommands(text: string): string {
  return escapeHtml(text).replace(/envrizz [a-z-]+( --overwrite)?/g, m => `<code>${m}</code>`);
}

const YES = `<span class="state">${icon('check', 'ok')}Yes</span>`;

function renderFiles(files: FileEntry[]): string {
  if (files.length === 0) {
    return '<p class="note">No env files on this machine or in AWS. Run <code>envrizz push</code> from a folder with .env files.</p>';
  }
  const rows = files.map(f => {
    const machine = f.onMachine ? YES : `<span class="state">${icon('cloud', 'warn')}No, run <code>envrizz pull</code> to get it</span>`;
    const aws = f.inAws ? YES : `<span class="state">${icon('laptop', 'warn')}No, run <code>envrizz push</code> to store it</span>`;
    const attention = f.onMachine !== f.inAws ? ' class="attention"' : '';
    return `<tr${attention}><td class="key"><code>${escapeHtml(f.file)}</code></td><td>${machine}</td><td>${aws}</td><td class="num">${f.keyCount}</td></tr>`;
  }).join('\n');

  return `<p class="sub">Every env file for this project, and where it is.</p>
<table class="keys">
  <thead><tr><th>File</th><th>On your machine</th><th>In AWS</th><th class="num">Keys</th></tr></thead>
  <tbody>
${rows}
  </tbody>
</table>`;
}

const AWS_CELL: Record<AwsCompare, string> = {
  'matches': `<span class="state">${icon('check', 'ok')}Matches</span>`,
  'differs': `<span class="state">${icon('notEqual', 'diff')}Different value</span>`,
  'not-in-aws': `<span class="state">${icon('laptop', 'warn')}Not in AWS</span>`,
  'not-on-machine': `<span class="state">${icon('cloud', 'warn')}Not on your machine</span>`,
};

const OTHER_CELL: Record<OtherCompare, string> = {
  'same': `<span class="state">${icon('check', 'ok')}Same</span>`,
  'different': `<span class="state">${icon('notEqual', 'muted')}Different</span>`,
  'missing': `<span class="state warn-text">${icon('minus', 'warn')}Missing there</span>`,
};

function whereLine(check: FileCheck): string {
  if (check.onMachine && check.inAws) return 'On your machine and in AWS';
  if (check.onMachine) return 'Only on your machine';
  return 'Only in AWS';
}

function gradeBadge(grade: Grade, size: 'small' | 'big'): string {
  return `<span class="grade grade-${grade.letter} grade-${size}" aria-label="Grade ${grade.letter}">${grade.letter}</span>`;
}

function renderCheck(check: FileCheck, index: number): string {
  const showAws = check.onMachine && check.inAws;
  const head = ['<th>Key</th>']
    .concat(showAws ? ['<th>vs AWS</th>'] : [])
    .concat(check.others.map(o => `<th>vs <code>${escapeHtml(o)}</code></th>`))
    .join('');

  const rows = check.rows.map(r => {
    const css = r.aws === 'differs' ? ' class="attention-serious"' : r.attention ? ' class="attention"' : '';
    const cells = (showAws ? [`<td>${AWS_CELL[r.aws!]}</td>`] : [])
      .concat(r.others.map(o => `<td>${OTHER_CELL[o]}</td>`))
      .join('');
    return `<tr${css}><td class="key"><code>${escapeHtml(r.key)}</code></td>${cells}</tr>`;
  }).join('\n');

  const todo = check.fixes.length === 0
    ? `<p class="line">${icon('check', 'ok')}Nothing to do. Every key matches.</p>`
    : `<div class="callout">${icon('info', '')}<div>
<p><strong>What to do</strong></p>
${check.fixes.map(f => `<p>${withCommands(f)}</p>`).join('\n')}
</div></div>`;

  return `<div id="env-${index}" role="tabpanel" hidden>
<section class="card">
  <div class="grade-head">
    ${gradeBadge(check.grade, 'big')}
    <div>
      <h2><code>${escapeHtml(check.file)}</code></h2>
      <p class="where">${whereLine(check)}</p>
      <p class="grade-summary">${escapeHtml(check.grade.summary)}</p>
    </div>
  </div>
  ${todo}
  <table class="keys">
    <thead><tr>${head}</tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
  <p class="note">A key is in sync when it matches AWS and every other env file has it. Grades: A is all keys, B is 85% or more, C 70%, D 50%, F below that or not in AWS.</p>
</section>
</div>`;
}

function renderChecks(checks: FileCheck[]): string {
  if (checks.length === 0) {
    return '<section class="card"><p class="note">No env files to check yet.</p></section>';
  }
  const tabs = checks.map((c, i) =>
    `<button class="tab" role="tab" data-group="env" data-panel="env-${i}" aria-selected="${i === 0}"><code>${escapeHtml(c.file)}</code>${gradeBadge(c.grade, 'small')}</button>`
  ).join('');
  return `<nav class="tabs subtabs" role="tablist">${tabs}</nav>
${checks.map(renderCheck).join('\n')}`;
}

function renderVariableTable(set: VariableSet, id: string, exampleExists: boolean | undefined, empty: string): string {
  if (set.rows.length === 0) return `<p class="note">${empty}</p>`;
  const yes = `<span class="present" aria-label="Present">${icon('check', 'ok')}</span>`;
  const no = '<span class="absent">Missing</span>';
  const withExample = exampleExists !== undefined;
  const head = set.files.map(f => `<th class="center"><code>${escapeHtml(f)}</code></th>`).join('') +
    (withExample ? '<th class="center"><code>.env.example</code></th>' : '') + '<th class="num">Files</th>';

  const rows = set.rows.map(v => {
    const count = v.present.filter(Boolean).length;
    const example = !withExample ? '' : `<td class="center">${!exampleExists ? '<span class="dim">No file</span>' : v.inExample ? yes : no}</td>`;
    const gap = count < set.files.length ? ' class="attention"' : '';
    return `<tr${gap} data-key="${escapeHtml(v.key.toLowerCase())}"><td class="key"><code>${escapeHtml(v.key)}</code></td>` +
      v.present.map(p => `<td class="center">${p ? yes : no}</td>`).join('') +
      `${example}<td class="num">${count} of ${set.files.length}</td></tr>`;
  }).join('\n');

  return `<table class="keys variable-table" id="${id}">
  <thead><tr><th>Variable</th>${head}</tr></thead>
  <tbody>
${rows}
  </tbody>
</table>`;
}

function renderVariables(variables: ReportData['variables'], exampleExists: boolean): string {
  return `<nav class="tabs subtabs" role="tablist">
  <button class="tab" role="tab" data-group="vars" data-panel="vars-local" aria-selected="true">On your machine</button>
  <button class="tab" role="tab" data-group="vars" data-panel="vars-aws" aria-selected="false">In AWS</button>
</nav>
<label class="search">${icon('search', '')}<input id="variable-search" type="search" placeholder="Find a variable" aria-label="Find a variable"></label>
<div id="vars-local" role="tabpanel">
<p class="sub">Every variable name in the env files on your machine, and which files have it.</p>
${renderVariableTable(variables.local, 'variables-local', exampleExists, 'No env files on your machine. Run <code>envrizz pull</code> to get them.')}
</div>
<div id="vars-aws" role="tabpanel" hidden>
<p class="sub">Every variable name stored in AWS, and which files have it.</p>
${renderVariableTable(variables.aws, 'variables-aws', undefined, 'Nothing is stored in AWS yet. Run <code>envrizz push</code> to store your env files.')}
</div>`;
}

function renderExampleTab(example: ExampleInfo): string {
  const parts: string[] = [];

  if (example.exists) {
    parts.push(`<p class="sub">You have a <code>.env.example</code> with ${example.keyCount} ${example.keyCount === 1 ? 'key' : 'keys'}.</p>`);
    if (example.missing.length) {
      parts.push(`<p class="line">${icon('minus', 'warn')}Missing from it: ${example.missing.map(k => `<code>${escapeHtml(k)}</code>`).join(', ')}</p>`);
    }
    if (example.extra.length) {
      parts.push(`<p class="line">${icon('info', 'muted')}Listed in it, but in none of your env files: ${example.extra.map(k => `<code>${escapeHtml(k)}</code>`).join(', ')}</p>`);
    }
    if (!example.missing.length && !example.extra.length) {
      parts.push(`<p class="line">${icon('check', 'ok')}It lists every key your env files share.</p>`);
    }
  } else {
    parts.push('<p class="sub">There is no <code>.env.example</code> in this folder yet.</p>');
  }

  if (example.preview) {
    parts.push(`<div class="preview-head">
  <span>What <code>envrizz generate-example</code> would write, from the keys in ${escapeHtml(listNames(example.sourceFiles))}:</span>
  <button type="button" class="copy" data-copy="example-preview">${icon('copy', '')}<span>Copy</span></button>
</div>
<pre id="example-preview">${escapeHtml(example.preview)}</pre>
<p class="note">Run <code>envrizz generate-example</code> in this folder to write the file. It also saves the descriptions in <code>envrizz.json</code>, and the pre-commit hook keeps the file up to date.</p>`);
  } else if (example.sourceFiles.length) {
    parts.push('<p class="note">Your env files share no keys, so there is nothing to put in a <code>.env.example</code>.</p>');
  } else {
    parts.push('<p class="note">There are no env files on this machine to build one from. Run <code>envrizz pull</code> first.</p>');
  }

  return parts.join('\n');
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
  --serious: #ec835a;
  --neutral: #8a8984;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text-primary); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
code, .mono, pre { font-family: "SF Mono", Menlo, Consolas, monospace; font-size: 13px; }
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
.tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border); margin-bottom: 20px; }
.tab { font: inherit; font-size: 15px; font-weight: 600; color: var(--text-secondary); background: none; border: 0; border-bottom: 3px solid transparent; padding: 10px 16px; margin-bottom: -1px; cursor: pointer; }
.tab:hover { color: var(--text-primary); }
.tab[aria-selected="true"] { color: var(--brand); border-bottom-color: var(--brand); }
.tab:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
section.card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 22px 24px; margin-bottom: 20px; }
section.card h2 { margin: 0 0 2px; font-size: 18px; }
section.card h2 code { font-size: 17px; }
.sub { margin: 0 0 16px; color: var(--text-secondary); font-size: 14px; }
.note { color: var(--text-secondary); margin: 12px 0 0; font-size: 14px; }
.line { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 14px; flex-wrap: wrap; }
table.keys { width: 100%; border-collapse: collapse; }
table.keys th, table.keys td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: middle; }
table.keys thead th { font-size: 12px; font-weight: 600; color: var(--text-secondary); text-transform: uppercase; letter-spacing: .04em; border-bottom: 2px solid var(--border); }
table.keys thead th code { text-transform: none; letter-spacing: 0; font-size: 12px; }
table.keys .num { text-align: right; font-variant-numeric: tabular-nums; }
table.keys tbody tr:hover { background: var(--surface-2); }
table.keys td.key code { font-weight: 600; }
tr.attention td.key { box-shadow: inset 3px 0 0 var(--warning); }
tr.attention-serious td.key { box-shadow: inset 3px 0 0 var(--serious); }
.state { display: inline-flex; align-items: center; gap: 7px; font-size: 14px; white-space: nowrap; }
.state code, .note code, .sub code, .line code { background: var(--surface-2); border-radius: 4px; padding: 1px 6px; }
.icon.ok { color: var(--good); }
.icon.diff { color: var(--serious); }
.icon.warn { color: #b07800; }
.icon.muted { color: var(--neutral); }
.state.warn-text { color: #8a5d00; }
.callout { display: flex; gap: 12px; align-items: flex-start; background: var(--brand-soft); border-radius: 10px; padding: 12px 16px; margin-top: 16px; font-size: 14px; }
.callout .icon { color: var(--brand); margin-top: 2px; }
.callout p { margin: 0 0 4px; }
.callout p:last-child { margin-bottom: 0; }
.callout code { background: #fff; border-radius: 4px; padding: 1px 6px; }
.preview-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 18px 0 8px; font-size: 14px; color: var(--text-secondary); }
.copy { display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 14px; font-weight: 600; color: var(--brand); background: var(--surface); border: 1px solid var(--brand); border-radius: 8px; padding: 6px 12px; cursor: pointer; }
.copy:hover { background: var(--brand-soft); }
pre { background: var(--surface-2); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; margin: 0; overflow-x: auto; line-height: 1.6; }
.subtabs { gap: 8px; border-bottom: 0; margin-bottom: 16px; flex-wrap: wrap; }
.subtabs .tab { display: inline-flex; align-items: center; gap: 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); padding: 8px 12px; margin: 0; }
.subtabs .tab[aria-selected="true"] { border-color: var(--brand); box-shadow: inset 0 0 0 1px var(--brand); color: var(--text-primary); }
.subtabs .tab code { font-size: 14px; font-weight: 600; }
.grade { display: inline-flex; align-items: center; justify-content: center; font-weight: 800; border-radius: 6px; color: #fff; flex: none; }
.grade-small { width: 24px; height: 24px; font-size: 13px; }
.grade-big { width: 64px; height: 64px; font-size: 34px; border-radius: 12px; }
.grade-A, .grade-B { background: #0a7f0a; }
.grade-C { background: #a86b00; }
.grade-D { background: #c0532a; }
.grade-F { background: #b02f2f; }
.grade-head { display: flex; align-items: center; gap: 18px; margin-bottom: 16px; }
.grade-head h2 { margin: 0; }
.where { margin: 0; color: var(--text-secondary); font-size: 14px; }
.grade-summary { margin: 4px 0 0; font-size: 15px; }
.callout { margin-bottom: 16px; }
table.keys .center { text-align: center; }
.present .icon { width: 18px; height: 18px; }
.absent { color: #8a5d00; font-size: 13px; font-weight: 600; }
.dim { color: var(--text-muted); font-size: 13px; }
.search { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; margin-bottom: 12px; color: var(--text-muted); }
.search input { border: 0; outline: 0; font: inherit; font-size: 14px; width: 240px; background: transparent; color: var(--text-primary); }
.search:focus-within { border-color: var(--brand); }
[hidden] { display: none !important; }
`;

const SCRIPT = `
(function () {
  function show(group, panelId) {
    document.querySelectorAll('.tab[data-group="' + group + '"]').forEach(function (t) {
      var on = t.getAttribute('data-panel') === panelId;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute('data-panel')).hidden = !on;
    });
  }
  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () {
      var group = t.getAttribute('data-group');
      show(group, t.getAttribute('data-panel'));
      if (group === 'main') history.replaceState(null, '', '#' + t.getAttribute('data-panel').replace('panel-', ''));
    });
  });
  var start = 'panel-' + location.hash.slice(1);
  show('main', document.getElementById(start) ? start : 'panel-files');
  ['env', 'vars'].forEach(function (group) {
    var first = document.querySelector('.tab[data-group="' + group + '"]');
    if (first) show(group, first.getAttribute('data-panel'));
  });

  var search = document.getElementById('variable-search');
  if (search) {
    search.addEventListener('input', function () {
      var q = search.value.trim().toLowerCase();
      document.querySelectorAll('.variable-table tbody tr').forEach(function (row) {
        row.hidden = q !== '' && row.getAttribute('data-key').indexOf(q) === -1;
      });
    });
  }

  document.querySelectorAll('[data-copy]').forEach(function (b) {
    b.addEventListener('click', function () {
      var text = document.getElementById(b.getAttribute('data-copy')).textContent;
      var label = b.querySelector('span');
      function done(msg) { label.textContent = msg; setTimeout(function () { label.textContent = 'Copy'; }, 1800); }
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(function () { done('Copied'); }, function () { done('Copy failed'); });
      } else {
        var area = document.createElement('textarea');
        area.value = text;
        document.body.appendChild(area);
        area.select();
        done(document.execCommand('copy') ? 'Copied' : 'Copy failed');
        area.remove();
      }
    });
  });
})();
`;

export function renderReport(data: ReportData): string {
  const logo = data.logo
    ? `<img class="logo" src="data:${data.logo.mime};base64,${data.logo.base64}" alt="${escapeHtml(data.title)} logo">`
    : '';
  const lastChanged = data.lastChanged
    ? `<span>Last changed in AWS <strong>${escapeHtml(formatDate(data.lastChanged))}</strong></span>`
    : '';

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
  <span>Project <strong class="mono">${escapeHtml(data.secretName)}</strong></span>
  <span>Stored in <strong>${escapeHtml(data.storeLabel)}</strong></span>
  <span>Region <strong>${escapeHtml(data.region)}</strong></span>
  ${lastChanged}
  <span>Report made <strong>${escapeHtml(formatDate(data.generatedAt))}</strong></span>
</div>
<nav class="tabs" role="tablist">
  <button class="tab" role="tab" data-group="main" data-panel="panel-files" aria-selected="true">Files</button>
  <button class="tab" role="tab" data-group="main" data-panel="panel-check" aria-selected="false">Environment check</button>
  <button class="tab" role="tab" data-group="main" data-panel="panel-variables" aria-selected="false">Variables</button>
  <button class="tab" role="tab" data-group="main" data-panel="panel-example" aria-selected="false">.env.example</button>
</nav>
<div id="panel-files" role="tabpanel">
<section class="card">
${renderFiles(data.files)}
</section>
</div>
<div id="panel-check" role="tabpanel" hidden>
${renderChecks(data.checks)}
</div>
<div id="panel-variables" role="tabpanel" hidden>
<section class="card">
${renderVariables(data.variables, data.example.exists)}
</section>
</div>
<div id="panel-example" role="tabpanel" hidden>
<section class="card">
${renderExampleTab(data.example)}
</section>
</div>
</div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
