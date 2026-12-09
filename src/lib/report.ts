import { EnvData, EnvParser } from './env-parser';

export interface ReportInput {
  secretName: string;
  region: string;
  version: string;
  generatedAt: Date;
  lastChanged?: Date;
  awsData: Record<string, string>;
  // Parsed .env files from this machine, keyed by file name; omit to skip the comparison
  localFiles?: Map<string, EnvData>;
}

export type CellState = 'set' | 'empty' | 'missing';

export interface ReportCell {
  file: string;
  state: CellState;
  // Same letter in one row means same value; values themselves never reach the report
  group?: string;
}

export type RowStatus = 'same' | 'differs' | 'gaps';

export interface ReportRow {
  key: string;
  status: RowStatus;
  cells: ReportCell[];
}

export interface FileDrift {
  file: string;
  inAws: boolean;
  onLocal: boolean;
  matches: number;
  differs: number;
  onlyAws: number;
  onlyLocal: number;
}

export interface ReportData {
  secretName: string;
  region: string;
  version: string;
  generatedAt: Date;
  lastChanged?: Date;
  files: string[];
  rows: ReportRow[];
  keysPerFile: { file: string; count: number }[];
  drift?: FileDrift[];
  stats: {
    files: number;
    keys: number;
    inEveryFile: number;
    gaps: number;
    differs: number;
  };
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function groupLabel(index: number): string {
  return index < LETTERS.length ? LETTERS[index] : `#${index + 1}`;
}

export function buildReport(input: ReportInput): ReportData {
  const awsFiles = new EnvParser().parseFromAWS(input.awsData);
  const files = [...awsFiles.keys()].sort();

  const allKeys = new Set<string>();
  for (const data of awsFiles.values()) {
    Object.keys(data).forEach(key => allKeys.add(key));
  }

  const rows: ReportRow[] = [...allKeys].sort().map(key => {
    const groups = new Map<string, string>();
    const cells: ReportCell[] = files.map(file => {
      const data = awsFiles.get(file)!;
      if (!(key in data)) {
        return { file, state: 'missing' };
      }
      const value = data[key];
      if (value === '') {
        return { file, state: 'empty' };
      }
      if (!groups.has(value)) {
        groups.set(value, groupLabel(groups.size));
      }
      return { file, state: 'set', group: groups.get(value) };
    });

    const hasEmpty = cells.some(c => c.state === 'empty');
    let status: RowStatus = 'same';
    if (cells.some(c => c.state === 'missing')) {
      status = 'gaps';
    } else if (groups.size > 1 || (hasEmpty && groups.size > 0)) {
      status = 'differs';
    }

    return { key, status, cells };
  });

  const keysPerFile = files.map(file => ({
    file,
    count: Object.keys(awsFiles.get(file)!).length,
  }));

  let drift: FileDrift[] | undefined;
  if (input.localFiles) {
    const driftFiles = [...new Set([...files, ...input.localFiles.keys()])].sort();
    drift = driftFiles.map(file => {
      const remote = awsFiles.get(file);
      const local = input.localFiles!.get(file);
      const entry: FileDrift = {
        file,
        inAws: remote !== undefined,
        onLocal: local !== undefined,
        matches: 0,
        differs: 0,
        onlyAws: 0,
        onlyLocal: 0,
      };
      const keys = new Set([...Object.keys(remote || {}), ...Object.keys(local || {})]);
      for (const key of keys) {
        const inRemote = remote !== undefined && key in remote;
        const inLocal = local !== undefined && key in local;
        if (inRemote && inLocal) {
          if (remote![key] === local![key]) entry.matches++;
          else entry.differs++;
        } else if (inRemote) {
          entry.onlyAws++;
        } else {
          entry.onlyLocal++;
        }
      }
      return entry;
    });
  }

  return {
    secretName: input.secretName,
    region: input.region,
    version: input.version,
    generatedAt: input.generatedAt,
    lastChanged: input.lastChanged,
    files,
    rows,
    keysPerFile,
    drift,
    stats: {
      files: files.length,
      keys: rows.length,
      inEveryFile: rows.filter(r => r.status !== 'gaps').length,
      gaps: rows.reduce((n, r) => n + r.cells.filter(c => c.state === 'missing').length, 0),
      differs: rows.filter(r => r.status === 'differs').length,
    },
  };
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

// Lucide icons (https://lucide.dev), inlined so the report has no outside requests
const ICONS: Record<string, string> = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  notEqual: '<path d="M5 9h14"/><path d="M5 15h14"/><path d="M19 5 5 19"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  laptop: '<path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
};

function icon(name: string, size = 16): string {
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

const BRAND_MARK = `<svg class="mark" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path transform="translate(7.2 10.2) scale(.4)" fill="currentColor" stroke-width="3" d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>`;

function formatDate(date: Date): string {
  return date.toLocaleString('en-US', {
    year: 'numeric', month: 'long', day: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
  });
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function cellTip(row: ReportRow, cell: ReportCell): string {
  const where = `${row.key} in ${cell.file}`;
  if (cell.state === 'missing') return `${where}: missing from this file`;
  if (cell.state === 'empty') return `${where}: set, but empty`;
  const twins = row.cells
    .filter(c => c !== cell && c.state === 'set' && c.group === cell.group)
    .map(c => c.file);
  if (row.cells.length === 1) return `${where}: set`;
  if (twins.length === 0) return `${where}: set, value used only in this file`;
  return `${where}: set, same value as ${twins.join(', ')}`;
}

function renderCell(row: ReportRow, cell: ReportCell): string {
  const tip = escapeHtml(cellTip(row, cell));
  if (cell.state === 'missing') {
    return `<td><span class="cell cell-missing" tabindex="0" data-tip="${tip}" aria-label="${tip}">${icon('alert', 14)}</span></td>`;
  }
  if (cell.state === 'empty') {
    return `<td><span class="cell cell-empty" tabindex="0" data-tip="${tip}" aria-label="${tip}">empty</span></td>`;
  }
  // Letters only where values differ; a row of identical values needs no labels
  const label = row.status === 'same' ? '' : escapeHtml(cell.group || '');
  return `<td><span class="cell cell-set" tabindex="0" data-tip="${tip}" aria-label="${tip}">${label}</span></td>`;
}

const ROW_BADGES: Record<RowStatus, string> = {
  same: `<span class="badge badge-same">${icon('check', 14)}Same everywhere</span>`,
  differs: `<span class="badge badge-differs">${icon('notEqual', 14)}Values differ</span>`,
  gaps: `<span class="badge badge-gaps">${icon('alert', 14)}Missing somewhere</span>`,
};

function renderMatrix(data: ReportData): string {
  const head = data.files.map(f => `<th scope="col"><span class="file">${escapeHtml(f)}</span></th>`).join('');
  const body = data.rows.map(row => {
    const missingIn = row.cells.filter(c => c.state === 'missing').length;
    const badge = row.status === 'gaps'
      ? ROW_BADGES.gaps.replace('Missing somewhere', `Missing in ${missingIn}`)
      : ROW_BADGES[row.status];
    return `<tr data-status="${row.status}" data-key="${escapeHtml(row.key.toLowerCase())}">` +
      `<th scope="row"><code>${escapeHtml(row.key)}</code></th>` +
      row.cells.map(c => renderCell(row, c)).join('') +
      `<td class="status">${badge}</td></tr>`;
  }).join('\n');

  return `<div class="matrix-wrap"><table class="matrix">
<thead><tr><th scope="col" class="corner">Key</th>${head}<th scope="col" class="status">Status</th></tr></thead>
<tbody>
${body}
</tbody>
</table>
<p class="empty-filter" hidden>No keys match that filter.</p></div>`;
}

function renderKeysPerFile(data: ReportData): string {
  const max = Math.max(1, ...data.keysPerFile.map(k => k.count));
  return data.keysPerFile.map(({ file, count }) => {
    const pct = (count / max) * 100;
    const tip = escapeHtml(`${file}: ${plural(count, 'key')}`);
    return `<div class="bar-row" tabindex="0" data-tip="${tip}">` +
      `<span class="bar-label file">${escapeHtml(file)}</span>` +
      `<span class="bar-track"><span class="bar" style="width:${pct.toFixed(2)}%"></span></span>` +
      `<span class="bar-value">${count}</span></div>`;
  }).join('\n');
}

const DRIFT_SEGMENTS: { field: keyof Pick<FileDrift, 'matches' | 'differs' | 'onlyAws' | 'onlyLocal'>; label: string; css: string; icon: string }[] = [
  { field: 'matches', label: 'Matches AWS', css: 'good', icon: 'check' },
  { field: 'differs', label: 'Different value', css: 'serious', icon: 'notEqual' },
  { field: 'onlyAws', label: 'Only in AWS (pull to get it)', css: 'neutral', icon: 'cloud' },
  { field: 'onlyLocal', label: 'Only on this machine (push to share)', css: 'warning', icon: 'laptop' },
];

function renderDrift(drift: FileDrift[] | undefined): string {
  if (!drift || !drift.some(d => d.onLocal)) {
    return `<p class="note">No .env files in this folder, so there is nothing to compare against AWS. Run <code>envrizz pull</code> to bring them down.</p>`;
  }

  const legend = DRIFT_SEGMENTS.map(s =>
    `<span class="legend-item"><span class="swatch swatch-${s.css}">${icon(s.icon, 12)}</span>${s.label}</span>`
  ).join('');

  const totals = drift.map(d => d.matches + d.differs + d.onlyAws + d.onlyLocal);
  const maxTotal = Math.max(1, ...totals);

  const bars = drift.map((d, i) => {
    const total = totals[i];
    const segments = DRIFT_SEGMENTS.filter(s => d[s.field] > 0).map(s => {
      const n = d[s.field];
      const tip = escapeHtml(`${d.file}: ${plural(n, 'key')} ${s.label.toLowerCase()}`);
      return `<span class="seg seg-${s.css}" style="flex-grow:${n}" tabindex="0" data-tip="${tip}"></span>`;
    }).join('');
    let where = '';
    if (!d.inAws) where = '<span class="tag">local only</span>';
    else if (!d.onLocal) where = '<span class="tag">AWS only</span>';
    return `<div class="drift-row"><span class="bar-label file">${escapeHtml(d.file)}${where}</span>` +
      `<span class="bar-track"><span class="stack" style="width:${((total / maxTotal) * 100).toFixed(2)}%">${segments}</span></span>` +
      `<span class="bar-value">${total}</span></div>`;
  }).join('\n');

  const tableRows = drift.map(d =>
    `<tr><th scope="row"><span class="file">${escapeHtml(d.file)}</span></th>` +
    DRIFT_SEGMENTS.map(s => `<td>${d[s.field]}</td>`).join('') + '</tr>'
  ).join('');

  return `<div class="legend">${legend}</div>
<div class="drift">${bars}</div>
<details class="table-view"><summary>Show as a table</summary>
<table class="plain"><thead><tr><th scope="col">File</th>${DRIFT_SEGMENTS.map(s => `<th scope="col">${s.label}</th>`).join('')}</tr></thead>
<tbody>${tableRows}</tbody></table></details>`;
}

function renderStats(data: ReportData): string {
  const tiles = [
    { value: data.stats.files, label: 'Env files' },
    { value: data.stats.keys, label: 'Unique keys' },
    { value: data.stats.inEveryFile, label: 'Keys in every file' },
    { value: data.stats.gaps, label: 'Missing entries', alert: data.stats.gaps > 0 },
    { value: data.stats.differs, label: 'Keys with different values' },
  ];
  return tiles.map(t =>
    `<div class="tile${t.alert ? ' tile-alert' : ''}"><span class="tile-value">${t.value}</span><span class="tile-label">${t.alert ? icon('alert', 14) : ''}${t.label}</span></div>`
  ).join('');
}

const STYLES = `
.report {
  color-scheme: light;
  --bg: #f7f6f4;
  --surface: #ffffff;
  --surface-2: #f4f3f1;
  --border: #e7e5e1;
  --text-primary: #0b0b0b;
  --text-secondary: #52514e;
  --text-muted: #6b6a66;
  --brand: #bb3489;
  --brand-ink: #ffffff;
  --brand-soft: #f9e6f1;
  --good: #0ca30c;
  --warning: #fab219;
  --serious: #ec835a;
  --neutral: #8a8984;
  --hatch: #d9d7d2;
}
@media (prefers-color-scheme: dark) {
  :root:where(:not([data-theme="light"])) .report {
    color-scheme: dark;
    --bg: #121211;
    --surface: #1a1a19;
    --surface-2: #232321;
    --border: #2e2e2b;
    --text-primary: #f0efec;
    --text-secondary: #c3c2b7;
    --text-muted: #a3a29b;
    --brand: #fb19bc;
    --brand-ink: #1a1a19;
    --brand-soft: #3a1630;
    --neutral: #8f8e88;
    --hatch: #3b3b38;
  }
}
:root[data-theme="dark"] .report {
  color-scheme: dark;
  --bg: #121211;
  --surface: #1a1a19;
  --surface-2: #232321;
  --border: #2e2e2b;
  --text-primary: #f0efec;
  --text-secondary: #c3c2b7;
  --text-muted: #a3a29b;
  --brand: #fb19bc;
  --brand-ink: #1a1a19;
  --brand-soft: #3a1630;
  --neutral: #8f8e88;
  --hatch: #3b3b38;
}
* { box-sizing: border-box; }
body { margin: 0; }
.report {
  min-height: 100vh;
  background: var(--bg);
  color: var(--text-primary);
  font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  padding: 32px 24px 48px;
}
.page { max-width: 1160px; margin: 0 auto; }
code, .file, .mono { font-family: "SF Mono", Menlo, Consolas, monospace; font-size: 13px; }
.icon { flex: none; vertical-align: -2px; }
header.top {
  display: flex; align-items: center; gap: 16px;
  padding-bottom: 20px; border-bottom: 3px solid var(--brand); margin-bottom: 24px;
}
.mark { color: var(--brand); }
.brand-name { font-size: 26px; font-weight: 800; letter-spacing: -0.02em; color: var(--brand); }
.title { flex: 1; }
.title h1 { margin: 0; font-size: 20px; font-weight: 700; }
.title p { margin: 2px 0 0; color: var(--text-secondary); font-size: 14px; }
.meta { display: flex; flex-wrap: wrap; gap: 6px 20px; color: var(--text-secondary); font-size: 13px; margin-bottom: 20px; }
.meta strong { color: var(--text-primary); font-weight: 600; }
.theme-toggle {
  display: inline-flex; align-items: center; gap: 6px; cursor: pointer;
  background: var(--surface); color: var(--text-secondary); border: 1px solid var(--border);
  border-radius: 8px; padding: 6px 10px; font: inherit; font-size: 13px;
}
.theme-toggle:hover { color: var(--brand); border-color: var(--brand); }
.privacy {
  display: flex; align-items: center; gap: 10px;
  background: var(--brand-soft); color: var(--text-primary);
  border-radius: 10px; padding: 10px 14px; font-size: 14px; margin-bottom: 24px;
}
.privacy .icon { color: var(--brand); }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin-bottom: 28px; }
.tile { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 4px; }
.tile-value { font-size: 32px; font-weight: 750; line-height: 1.1; font-variant-numeric: tabular-nums; }
.tile-label { color: var(--text-secondary); font-size: 13px; display: inline-flex; align-items: center; gap: 6px; }
.tile-alert { border-color: var(--warning); }
.tile-alert .icon { color: var(--text-primary); }
section.card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 20px 22px; margin-bottom: 20px; }
section.card h2 { margin: 0 0 4px; font-size: 17px; }
section.card .sub { margin: 0 0 16px; color: var(--text-secondary); font-size: 14px; }
.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 14px; }
.search { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; background: var(--surface); color: var(--text-muted); }
.search input { border: 0; outline: 0; background: transparent; color: var(--text-primary); font: inherit; font-size: 14px; width: 200px; }
.search:focus-within { border-color: var(--brand); }
.chip { border: 1px solid var(--border); background: var(--surface); color: var(--text-secondary); border-radius: 999px; padding: 5px 12px; font: inherit; font-size: 13px; cursor: pointer; }
.chip:hover { border-color: var(--brand); color: var(--text-primary); }
.chip[aria-pressed="true"] { background: var(--brand); border-color: var(--brand); color: var(--brand-ink); }
.matrix-wrap { overflow-x: auto; }
table.matrix { border-collapse: separate; border-spacing: 2px; }
.matrix th, .matrix td { padding: 0; text-align: center; font-weight: 500; }
.matrix thead th { color: var(--text-secondary); font-size: 12px; padding: 0 6px 8px; white-space: nowrap; vertical-align: bottom; }
.matrix thead th.corner, .matrix tbody th { text-align: left; }
.matrix tbody th { padding: 0 14px 0 0; white-space: nowrap; position: sticky; left: 0; background: var(--surface); }
.matrix tbody th code { color: var(--text-primary); }
.matrix td.status, .matrix th.status { text-align: left; padding-left: 12px; }
.matrix tbody tr:hover th code { color: var(--brand); }
.cell {
  display: flex; align-items: center; justify-content: center;
  width: 100%; min-width: 112px; height: 28px; border-radius: 4px;
  font-size: 12px; font-weight: 700; outline-offset: 2px;
}
.cell:focus-visible { outline: 2px solid var(--brand); }
.cell-set { background: var(--brand); color: var(--brand-ink); }
.cell-empty {
  color: var(--text-secondary); font-weight: 500;
  background: repeating-linear-gradient(45deg, var(--surface-2) 0 6px, var(--hatch) 6px 8px);
}
.cell-missing {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--warning) 22%, transparent);
  border: 1.5px dashed var(--warning);
}
.badge { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text-secondary); white-space: nowrap; }
.badge-same .icon { color: var(--good); }
.badge-differs .icon { color: var(--brand); }
.badge-gaps { color: var(--text-primary); }
.badge-gaps .icon { color: var(--text-primary); }
.key-legend { display: flex; flex-wrap: wrap; gap: 8px 20px; margin-top: 14px; color: var(--text-secondary); font-size: 13px; }
.key-legend span { display: inline-flex; align-items: center; gap: 8px; }
.key-legend .cell { width: 34px; min-width: 34px; height: 20px; font-size: 11px; }
.empty-filter { color: var(--text-secondary); padding: 12px 0; }
.grid-2 { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; }
.bar-row, .drift-row { display: grid; grid-template-columns: minmax(120px, 220px) 1fr 44px; align-items: center; gap: 12px; padding: 5px 0; }
.bar-label { color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-flex; align-items: center; gap: 8px; }
.bar-track { height: 18px; display: block; }
.bar { display: block; height: 100%; background: var(--brand); border-radius: 0 4px 4px 0; min-width: 4px; }
.bar-row:hover .bar, .bar-row:focus-visible .bar { filter: brightness(1.12); }
.bar-value { font-variant-numeric: tabular-nums; color: var(--text-secondary); text-align: right; font-size: 13px; }
.stack { display: flex; gap: 2px; height: 18px; }
.seg { display: block; min-width: 6px; }
.seg:first-child { border-radius: 4px 0 0 4px; }
.seg:last-child { border-radius: 0 4px 4px 0; }
.seg:only-child { border-radius: 4px; }
.seg:hover, .seg:focus-visible { filter: brightness(1.1); outline: none; }
.seg-good, .swatch-good { background: var(--good); }
.seg-serious, .swatch-serious { background: var(--serious); }
.seg-neutral, .swatch-neutral { background: var(--neutral); }
.seg-warning, .swatch-warning { background: var(--warning); }
.legend { display: flex; flex-wrap: wrap; gap: 8px 20px; margin-bottom: 12px; font-size: 13px; color: var(--text-secondary); }
.legend-item { display: inline-flex; align-items: center; gap: 8px; }
.swatch { width: 20px; height: 20px; border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; color: #1a1a19; }
.tag { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 11px; color: var(--text-secondary); border: 1px solid var(--border); border-radius: 999px; padding: 0 8px; }
.note { color: var(--text-secondary); margin: 0; }
details.table-view { margin-top: 14px; }
details.table-view summary { cursor: pointer; color: var(--text-secondary); font-size: 13px; }
table.plain { border-collapse: collapse; margin-top: 10px; font-size: 13px; width: 100%; }
table.plain th, table.plain td { border-bottom: 1px solid var(--border); padding: 6px 10px; text-align: right; }
table.plain th:first-child { text-align: left; }
table.plain thead th { color: var(--text-secondary); font-weight: 600; }
footer { color: var(--text-muted); font-size: 13px; text-align: center; margin-top: 28px; }
footer a { color: var(--brand); }
.tooltip {
  position: fixed; z-index: 10; pointer-events: none; max-width: 320px;
  background: var(--text-primary); color: var(--surface);
  font-size: 13px; padding: 6px 10px; border-radius: 6px;
  box-shadow: 0 4px 14px rgba(0,0,0,.18); opacity: 0; transition: opacity .08s;
}
.tooltip.show { opacity: 1; }
@media (forced-colors: active) {
  .cell-set, .bar, .seg { forced-color-adjust: none; border: 1px solid CanvasText; }
}
`;

const SCRIPT = `
(function () {
  var root = document.documentElement;
  var toggle = document.getElementById('theme-toggle');
  function isDark() {
    var t = root.getAttribute('data-theme');
    if (t) return t === 'dark';
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  function paintToggle() {
    toggle.querySelector('.to-dark').hidden = isDark();
    toggle.querySelector('.to-light').hidden = !isDark();
  }
  toggle.addEventListener('click', function () {
    root.setAttribute('data-theme', isDark() ? 'light' : 'dark');
    paintToggle();
  });
  paintToggle();

  var tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  // Inside .report so the tooltip picks up the theme colors and font
  document.querySelector('.report').appendChild(tip);
  function place(x, y) {
    var w = tip.offsetWidth, h = tip.offsetHeight;
    var left = Math.min(x + 14, window.innerWidth - w - 8);
    var top = y + 16 + h > window.innerHeight ? y - h - 12 : y + 16;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  }
  function show(el, x, y) {
    tip.textContent = el.getAttribute('data-tip');
    tip.classList.add('show');
    place(x, y);
  }
  function hide() { tip.classList.remove('show'); }
  document.querySelectorAll('[data-tip]').forEach(function (el) {
    el.addEventListener('mousemove', function (e) { show(el, e.clientX, e.clientY); });
    el.addEventListener('mouseleave', hide);
    el.addEventListener('focus', function () {
      var r = el.getBoundingClientRect();
      show(el, r.left, r.bottom);
    });
    el.addEventListener('blur', hide);
  });

  var search = document.getElementById('key-search');
  var chips = document.querySelectorAll('.chip');
  var rows = document.querySelectorAll('table.matrix tbody tr');
  var emptyMsg = document.querySelector('.empty-filter');
  var mode = 'all';
  function applyFilter() {
    var q = search.value.trim().toLowerCase();
    var shown = 0;
    rows.forEach(function (row) {
      var okText = !q || row.getAttribute('data-key').indexOf(q) !== -1;
      var okMode = mode === 'all' || row.getAttribute('data-status') === mode;
      row.hidden = !(okText && okMode);
      if (!row.hidden) shown++;
    });
    emptyMsg.hidden = shown !== 0;
  }
  search.addEventListener('input', applyFilter);
  chips.forEach(function (chip) {
    chip.addEventListener('click', function () {
      mode = chip.getAttribute('data-mode');
      chips.forEach(function (c) { c.setAttribute('aria-pressed', String(c === chip)); });
      applyFilter();
    });
  });
})();
`;

export function renderReport(data: ReportData): string {
  const lastChanged = data.lastChanged
    ? `<span>Last changed in AWS <strong>${escapeHtml(formatDate(data.lastChanged))}</strong></span>`
    : '';
  const count = (status: RowStatus) => data.rows.filter(r => r.status === status).length;

  const keysSection = data.rows.length === 0
    ? '<p class="note">This secret has no keys in it yet. Run <code>envrizz push</code> to fill it.</p>'
    : `<div class="filters">
  <label class="search">${icon('search', 14)}<input id="key-search" type="search" placeholder="Filter keys" aria-label="Filter keys"></label>
  <button class="chip" data-mode="all" aria-pressed="true">All (${data.rows.length})</button>
  <button class="chip" data-mode="gaps" aria-pressed="false">Missing somewhere (${count('gaps')})</button>
  <button class="chip" data-mode="differs" aria-pressed="false">Values differ (${count('differs')})</button>
  <button class="chip" data-mode="same" aria-pressed="false">Same everywhere (${count('same')})</button>
</div>
${renderMatrix(data)}
<div class="key-legend">
  <span><span class="cell cell-set">A</span>Set. Matching letters in a row mean matching values</span>
  <span><span class="cell cell-empty"></span>Set, but empty</span>
  <span><span class="cell cell-missing">${icon('alert', 12)}</span>Missing from that file</span>
</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(data.secretName)} - envrizz report</title>
<style>${STYLES}</style>
</head>
<body>
<div class="report">
<div class="page">
<header class="top">
  ${BRAND_MARK}
  <span class="brand-name">envrizz</span>
  <div class="title">
    <h1>${escapeHtml(data.secretName)}</h1>
    <p>Every key in every file. The receipts, without the secrets.</p>
  </div>
  <button id="theme-toggle" class="theme-toggle" type="button"><span class="to-dark">${icon('moon', 14)} Dark</span><span class="to-light" hidden>${icon('sun', 14)} Light</span></button>
</header>
<div class="meta">
  <span>Secret <strong class="mono">${escapeHtml(data.secretName)}</strong></span>
  <span>Region <strong>${escapeHtml(data.region)}</strong></span>
  ${lastChanged}
  <span>Report made <strong>${escapeHtml(formatDate(data.generatedAt))}</strong></span>
</div>
<div class="privacy">${icon('lock', 18)}<span>No values are in this file. It only knows key names, and whether two files share the same value.</span></div>
<div class="tiles">${renderStats(data)}</div>
<section class="card">
  <h2>Keys by file</h2>
  <p class="sub">Each row is a key, each column is a .env file stored in AWS. Hover a cell for the details.</p>
  ${keysSection}
</section>
<div class="grid-2">
<section class="card">
  <h2>Keys per file</h2>
  <p class="sub">How many keys each file holds in AWS.</p>
  ${data.keysPerFile.length ? renderKeysPerFile(data) : '<p class="note">No files yet.</p>'}
</section>
<section class="card">
  <h2>This machine vs AWS</h2>
  <p class="sub">How the .env files in this folder compare to what is stored in AWS.</p>
  ${renderDrift(data.drift)}
</section>
</div>
<footer>Made by <a href="https://www.npmjs.com/package/envrizz">envrizz</a> ${escapeHtml(data.version)}. Give your .env files that rizz.</footer>
</div>
</div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
