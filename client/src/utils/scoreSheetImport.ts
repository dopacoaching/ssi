import * as XLSX from 'xlsx-js-style';

// Parses an OMR "Score List" .xlsx (columns include CANDIDATE ID and Total)
// into a map of normalised candidate id -> total marks. Every other column
// (per-subject R/L, R/W/L, %, GRADE) is ignored: test details come from the form.
//
// The OMR software marks problem cells in red (fill or font). Any data row
// with a red cell, in any column, is treated as an error: it is NOT imported,
// and is reported so the teacher can enter that mark by hand.

export interface ScoreSheetRow { candidateId: string; name: string; total: number }

export interface SheetError {
  /** Spreadsheet row number as Excel shows it (1-based). */
  row: number;
  /** Normalised candidate id, '' if the row has none. */
  candidateId: string;
  name: string;
  reason: string;
}

export interface ScoreSheet {
  /** Rows imported cleanly. */
  rows: Map<string, ScoreSheetRow>;
  /** Rows not imported: red cells, unreadable Total, conflicting duplicates. */
  errors: SheetError[];
}

/** Candidate IDs and Reg Nos. are compared after trimming, upper-casing, removing spaces and leading zeros. */
export function normaliseId(v: unknown): string {
  return String(v ?? '').trim().toUpperCase().replace(/\s+/g, '').replace(/^0+(?=.)/, '');
}

const headerKey = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

type Color = { rgb?: string; indexed?: number } | undefined;

// Red-ish: red channel clearly dominant and green ≈ blue, so it catches
// FF0000, C00000, 9C0006 (Excel "Bad" text) and FFC7CE (Excel "Bad" fill)
// but not orange, peach, pink-purple or the sheet's normal blue fill.
function isRed(c: Color): boolean {
  if (!c) return false;
  if (c.indexed === 2 || c.indexed === 10) return true; // legacy palette red
  const hex = (c.rgb || '').replace(/^#/, '').slice(-6);
  if (!/^[0-9A-Fa-f]{6}$/.test(hex)) return false;
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  return r >= 0x99 && r - Math.max(g, b) >= 0x30 && Math.abs(g - b) <= 0x30;
}

function asText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content instanceof Uint8Array) return new TextDecoder().decode(content);
  if (Array.isArray(content)) return new TextDecoder().decode(Uint8Array.from(content as number[]));
  return '';
}

/** Cells ("A1" refs) of the first sheet whose font or fill is red. */
function findRedCells(wb: XLSX.WorkBook): Set<string> {
  const red = new Set<string>();
  const w = wb as any;
  const styles = w.Styles;
  const path: string | undefined = w.Directory?.sheets?.[0];
  const file = path && w.files?.[path.replace(/^\//, '')];
  if (!styles?.CellXf || !file) return red;
  const xml = asText(file.content);
  for (const m of xml.matchAll(/<c\s([^>]*?)\/?>/g)) {
    const ref = m[1].match(/\br="([A-Z]+\d+)"/)?.[1];
    const s = m[1].match(/\bs="(\d+)"/)?.[1];
    if (!ref || s == null) continue;
    const xf = styles.CellXf[Number(s)];
    if (!xf) continue;
    const font = styles.Fonts?.[Number(xf.fontId)];
    const fill = styles.Fills?.[Number(xf.fillId)];
    const solid = fill && fill.patternType && fill.patternType !== 'none' && fill.patternType !== 'gray125';
    if (isRed(font?.color) || (solid && isRed(fill.fgColor))) red.add(ref);
  }
  return red;
}

export async function parseScoreSheet(file: File): Promise<ScoreSheet> {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellStyles: true, bookFiles: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws || !ws['!ref']) throw new Error('The file has no data in its first sheet');
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null });
  // grid[i][j] is the cell at (origin.r + i, origin.c + j)
  const origin = XLSX.utils.decode_range(ws['!ref']).s;
  const redCells = findRedCells(wb);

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
  const headers = (grid[headerIdx] || []).map(h => String(h ?? '').trim());

  const rows = new Map<string, ScoreSheetRow>();
  const errors: SheetError[] = [];
  for (let i = headerIdx + 1; i < grid.length; i++) {
    const r = grid[i] || [];
    const rowNo = origin.r + i + 1;
    const candidateId = normaliseId(r[idCol]);
    const name = nameCol === -1 ? '' : String(r[nameCol] ?? '').trim();

    const redCols: string[] = [];
    for (let j = 0; j < Math.max(r.length, headers.length); j++) {
      if (redCells.has(XLSX.utils.encode_cell({ r: origin.r + i, c: origin.c + j }))) {
        const val = r[j] == null || r[j] === '' ? 'blank' : String(r[j]);
        redCols.push(`${headers[j] || XLSX.utils.encode_col(origin.c + j)} (${val})`);
      }
    }
    const isBlankRow = r.every(v => v == null || String(v).trim() === '');
    if (isBlankRow && redCols.length === 0) continue;
    if (redCols.length) {
      errors.push({ row: rowNo, candidateId, name, reason: `marked red in the sheet: ${redCols.join(', ')}` });
      if (candidateId) rows.delete(candidateId); // an earlier clean row for the same id is not trusted either
      continue;
    }
    if (!candidateId) {
      // A filled row without an id (e.g. a totals/footer row) only matters if it has a name.
      if (name) errors.push({ row: rowNo, candidateId, name, reason: 'no CANDIDATE ID' });
      continue;
    }

    const raw = r[totalCol];
    const total = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
    if (raw == null || String(raw).trim() === '' || !isFinite(total)) {
      errors.push({ row: rowNo, candidateId, name, reason: `Total is not a number (${raw == null || raw === '' ? 'blank' : String(raw)})` });
      rows.delete(candidateId);
      continue;
    }
    const prev = rows.get(candidateId);
    if (prev) {
      if (prev.total !== total) {
        rows.delete(candidateId);
        errors.push({ row: rowNo, candidateId, name, reason: `CANDIDATE ID appears twice with different totals (${prev.total} and ${total})` });
      }
      continue;
    }
    if (errors.some(e => e.candidateId === candidateId)) continue; // already rejected
    rows.set(candidateId, { candidateId, name, total });
  }
  return { rows, errors };
}
