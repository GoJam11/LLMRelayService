export function redactSecret(secret: string | undefined | null): string {
  if (!secret) return '(not set)';
  const value = secret.trim();
  if (value.length <= 8) return '****';
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

export function formatTable(headers: string[], rows: Array<Array<string | number | boolean | null | undefined>>): string {
  if (rows.length === 0) return '(empty)';
  const stringRows = rows.map((row) =>
    row.map((cell) => (cell === null || cell === undefined ? '-' : String(cell))),
  );
  const widths = headers.map((header, idx) =>
    Math.max(header.length, ...stringRows.map((row) => (row[idx] ?? '').length)),
  );
  const line = (cells: string[]) => cells.map((cell, idx) => cell.padEnd(widths[idx] ?? cell.length)).join('  ');
  const sep = widths.map((w) => '-'.repeat(w)).join('  ');
  return [line(headers), sep, ...stringRows.map(line)].join('\n');
}

export function formatKeyValue(entries: Array<[string, unknown]>): string {
  const maxKey = Math.max(0, ...entries.map(([k]) => k.length));
  return entries
    .map(([k, v]) => {
      const rendered = v === undefined || v === null ? '-' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      return `${k.padEnd(maxKey)}  ${rendered}`;
    })
    .join('\n');
}

export function formatTimestamp(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '-';
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

export function formatUsd(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return '-';
  return `$${amount.toFixed(amount < 0.01 && amount > 0 ? 4 : 2)}`;
}
