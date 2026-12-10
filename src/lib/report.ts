import * as fs from 'fs';
import * as path from 'path';
import { EnvData, EnvParser } from './env-parser';
import { commonKeys, renderExample } from './example';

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

export interface FileCheck {
  file: string;
  onMachine: boolean;
  inAws: boolean;
  others: string[];
  rows: CheckRow[];
  fixes: string[];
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
  region: string;
  consoleUrl: string;
  generatedAt: Date;
  lastChanged?: Date;
  files: FileEntry[];
  checks: FileCheck[];
  example: ExampleInfo;
}

export function secretConsoleUrl(secretName: string, region: string): string {
  return `https://${region}.console.aws.amazon.com/secretsmanager/secret?name=${encodeURIComponent(secretName)}&region=${encodeURIComponent(region)}`;
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function isAre(names: string[]): string {
  return names.length === 1 ? 'is' : 'are';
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

  return {
    title: input.title,
    logo: input.logo,
    secretName: input.secretName,
    region: input.region,
    consoleUrl: secretConsoleUrl(input.secretName, input.region),
    generatedAt: input.generatedAt,
    lastChanged: input.lastChanged,
    files,
    checks,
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
  if (check.onMachine && check.inAws) return 'On your machine and in AWS.';
  if (check.onMachine) return 'Only on your machine.';
  return 'Only in AWS.';
}

function renderCheck(check: FileCheck): string {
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

  const callout = check.fixes.length === 0 ? '' : `<div class="callout">${icon('info', '')}<div>
${check.fixes.map(f => `<p>${withCommands(f)}</p>`).join('\n')}
</div></div>`;

  return `<section class="card">
  <h2><code>${escapeHtml(check.file)}</code></h2>
  <p class="sub">${whereLine(check)} ${check.rows.length} ${check.rows.length === 1 ? 'key' : 'keys'}.</p>
  <table class="keys">
    <thead><tr>${head}</tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
  ${callout}
</section>`;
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
[hidden] { display: none !important; }
`;

const SCRIPT = `
(function () {
  var tabs = document.querySelectorAll('.tab');
  function show(name) {
    tabs.forEach(function (t) {
      var on = t.getAttribute('data-tab') === name;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById('panel-' + t.getAttribute('data-tab')).hidden = !on;
    });
  }
  tabs.forEach(function (t) {
    t.addEventListener('click', function () {
      show(t.getAttribute('data-tab'));
      history.replaceState(null, '', '#' + t.getAttribute('data-tab'));
    });
  });
  var start = location.hash.slice(1);
  show(document.getElementById('panel-' + start) ? start : 'files');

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
  const checks = data.checks.length
    ? data.checks.map(renderCheck).join('\n')
    : '<section class="card"><p class="note">No env files to check yet.</p></section>';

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
<nav class="tabs" role="tablist">
  <button class="tab" role="tab" data-tab="files" aria-selected="true">Files</button>
  <button class="tab" role="tab" data-tab="check" aria-selected="false">Environment check</button>
  <button class="tab" role="tab" data-tab="example" aria-selected="false">.env.example</button>
</nav>
<div id="panel-files" role="tabpanel">
<section class="card">
${renderFiles(data.files)}
</section>
</div>
<div id="panel-check" role="tabpanel" hidden>
${checks}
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
