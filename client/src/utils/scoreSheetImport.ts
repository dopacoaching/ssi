import * as XLSX from 'xlsx-js-style';

// Parses an OMR "Score List" .xlsx (columns include CANDIDATE ID and Total)
// into a map of normalised candidate id -> total marks. Every other column
// (per-subject R/L, R/W/L, %, GRADE) is ignored: test details come from the form.

export interface ScoreSheetRow { candidateId: string; name: string; total: number }

export interface ScoreSheet {
  rows: Map<string, ScoreSheetRow>;
  /** Rows that had a candidate id but no usable Total, or a conflicting duplicate. */
  problems: string[];
}

/** Candidate IDs and Reg Nos. are compared after trimming, upper-casing, removing spaces and leading zeros. */
export function normaliseId(v: unknown): string {
  return String(v ?? '').trim().toUpperCase().replace(/\s+/g, '').replace(/^0+(?=.)/, '');
}

const headerKey = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export async function parseScoreSheet(file: File): Promise<ScoreSheet> {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw new Error('The file has no sheets');
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null });

  // The header row is normally the first, but tolerate a title row or two above it.
  let headerIdx = -1, idCol = -1, totalCol = -1, nameCol = -1;
  for (let i = 0; i < Math.min(grid.length, 15); i++) {
    const keys = (grid[i] || []).map(headerKey);
    const id = keys.indexOf('CANDIDATEID');
    const total = keys.indexOf('TOTAL');
    if (id !== -1 && total !== -1) {
      headerIdx = i; idCol = id; totalCol = total; nameCol = keys.indexOf('CANDIDATENAME');
      break;
    }
  }
  if (headerIdx === -1) throw new Error('Could not find the "CANDIDATE ID" and "Total" columns in the first sheet');

  const rows = new Map<string, ScoreSheetRow>();
  const problems: string[] = [];
  for (const r of grid.slice(headerIdx + 1)) {
    if (!r) continue;
    const candidateId = normaliseId(r[idCol]);
    if (!candidateId) continue; // blank / footer row
    const name = nameCol === -1 ? '' : String(r[nameCol] ?? '').trim();
    const raw = r[totalCol];
    const total = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
    if (raw == null || String(raw).trim() === '' || !isFinite(total)) {
      problems.push(`${candidateId}${name ? ` (${name})` : ''}: no valid Total`);
      continue;
    }
    const prev = rows.get(candidateId);
    if (prev && prev.total !== total) {
      problems.push(`${candidateId}: appears twice with different totals (${prev.total}, ${total}), kept the first`);
      continue;
    }
    if (!prev) rows.set(candidateId, { candidateId, name, total });
  }
  return { rows, problems };
}
