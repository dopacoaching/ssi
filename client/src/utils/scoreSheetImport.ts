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
  /** Set when the red-cell check could not run fully; the teacher must be told. */
  warning: string | null;
}

/** Candidate IDs and Reg Nos. are compared after trimming, upper-casing, removing spaces and leading zeros. */
export function normaliseId(v: unknown): string {
  return String(v ?? '').trim().toUpperCase().replace(/\s+/g, '').replace(/^0+(?=.)/, '');
}

const headerKey = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// The parser reports palette colours as `index` in fonts and `indexed` in fills.
type Color = { rgb?: string; indexed?: number; index?: number; theme?: number; tint?: number } | undefined;

// Excel's legacy 64-colour palette (indexes 0-7 repeat 8-15; 64/65 are
// "system foreground/background" and never mean red).
const INDEXED = [
  '000000','FFFFFF','FF0000','00FF00','0000FF','FFFF00','FF00FF','00FFFF',
  '000000','FFFFFF','FF0000','00FF00','0000FF','FFFF00','FF00FF','00FFFF',
  '800000','008000','000080','808000','800080','008080','C0C0C0','808080',
  '9999FF','993366','FFFFCC','CCFFFF','660066','FF8080','0066CC','CCCCFF',
  '000080','FF00FF','FFFF00','00FFFF','800080','800000','008080','0000FF',
  '00CCFF','CCFFFF','CCFFCC','FFFF99','99CCFF','FF99CC','CC99FF','FFCC99',
  '3366FF','33CCCC','99CC00','FFCC00','FF9900','FF6600','666699','969696',
  '003366','339966','003300','333300','993300','993366','333399','333333',
];

// Excel tint: lighten (tint > 0) or darken (tint < 0) in HSL space.
function applyTint(hex: string, tint: number): string {
  const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, sat = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat, p = 2 * l - q;
  const hue = (t: number) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  const out = sat === 0 ? [l, l, l] : [hue(h + 1 / 3), hue(h), hue(h - 1 / 3)];
  return out.map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** RGB hex of a colour; null if it can't be resolved, undefined if it is "no colour" / system default. */
function resolveColor(c: Color, theme: { rgb?: string }[]): string | null | undefined {
  if (!c) return undefined;
  const ok = (h?: string) => (h && /^[0-9A-Fa-f]{6,8}$/.test(h.replace(/^#/, '')) ? h.replace(/^#/, '').slice(-6).toUpperCase() : null);
  // The parser usually resolves theme + tint into rgb already. (For palette
  // colours it can produce a malformed rgb like "ff00"; ok() rejects that.)
  const direct = ok(c.rgb);
  if (direct) return direct;
  if (c.theme != null) {
    const base = ok(theme[c.theme]?.rgb);
    if (!base) return null;
    return c.tint ? applyTint(base, c.tint) : base;
  }
  const idx = c.indexed ?? c.index;
  if (idx != null) {
    if (idx >= 64) return undefined;
    return INDEXED[idx] ?? null;
  }
  return c.rgb ? null : undefined;
}

// Red-ish: red channel clearly dominant and green ≈ blue, so it catches
// FF0000, C00000, 800000, 9C0006 (Excel "Bad" text) and FFC7CE (Excel "Bad"
// fill) but not orange, peach, pink-purple or the sheet's normal blue fill.
function isRedHex(hex: string): boolean {
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  return r >= 0x80 && r - Math.max(g, b) >= 0x30 && Math.abs(g - b) <= 0x30;
}

function asText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content instanceof Uint8Array) return new TextDecoder().decode(content);
  if (content instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(content));
  if (Array.isArray(content)) return new TextDecoder().decode(Uint8Array.from(content as number[]));
  return '';
}

/**
 * Path inside the package of the workbook's first sheet (the one SheetNames[0]
 * and sheet_to_json read), resolved via workbook.xml + its relationships, not
 * via [Content_Types].xml order which can differ.
 */
function firstSheetPath(files: Record<string, { content: unknown }>): string | null {
  const wbXml = asText(files['xl/workbook.xml']?.content);
  const relsXml = asText(files['xl/_rels/workbook.xml.rels']?.content);
  const sheetTag = wbXml.match(/<(?:\w+:)?sheet\s[^>]*>/)?.[0];
  const rid = sheetTag?.match(/\br:id="([^"]+)"/)?.[1] || sheetTag?.match(/\b\w+:id="([^"]+)"/)?.[1];
  if (!rid) return null;
  for (const m of relsXml.matchAll(/<Relationship\s[^>]*>/g)) {
    if (m[0].match(/\bId="([^"]+)"/)?.[1] !== rid) continue;
    const target = m[0].match(/\bTarget="([^"]+)"/)?.[1];
    if (!target) return null;
    if (target.startsWith('/')) return target.slice(1);
    // relative to xl/, resolving any ../
    const parts = ['xl'];
    for (const seg of target.split('/')) {
      if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg);
    }
    return parts.join('/');
  }
  return null;
}

interface RedScan {
  red: Set<string>;
  /** Why the red check could not run, or some colours could not be read; null when fully checked. */
  warning: string | null;
}

/** Cells ("A1" refs) of the first sheet whose font or fill is red. */
function findRedCells(wb: XLSX.WorkBook): RedScan {
  const red = new Set<string>();
  const w = wb as any;
  const styles = w.Styles;
  const files = w.files as Record<string, { content: unknown }> | undefined;
  const skipped = (why: string): RedScan => ({
    red, warning: `Red cells could not be checked (${why}). Rows marked red in the sheet may have been imported; check the marks before saving.`,
  });
  if (!files) return skipped('the file is not an .xlsx workbook');
  if (!styles?.CellXf) return skipped('the file has no readable cell styles');
  const path = firstSheetPath(files);
  const file = path ? files[path] : undefined;
  if (!file) return skipped('the first sheet could not be located in the file');
  const xml = asText(file.content);
  if (!xml) return skipped('the first sheet could not be read');
  const theme: { rgb?: string }[] = w.Themes?.themeElements?.clrScheme || [];

  let unresolved = 0;
  const checkColor = (c: Color) => {
    const hex = resolveColor(c, theme);
    if (hex === null) { unresolved++; return false; }
    return hex ? isRedHex(hex) : false;
  };
  for (const m of xml.matchAll(/<c\s([^>]*?)\/?>/g)) {
    const ref = m[1].match(/\br="([A-Z]+\d+)"/)?.[1];
    const s = m[1].match(/\bs="(\d+)"/)?.[1];
    if (!ref || s == null) continue;
    const xf = styles.CellXf[Number(s)];
    if (!xf) continue;
    const font = styles.Fonts?.[Number(xf.fontId)];
    const fill = styles.Fills?.[Number(xf.fillId)];
    const pattern = fill?.patternType;
    const filled = pattern && pattern !== 'none' && pattern !== 'gray125';
    const redFont = checkColor(font?.color);
    // solid fills show fgColor; other patterns mix fg and bg, so either can make it red
    const redFill = filled && (checkColor(fill.fgColor) || (pattern !== 'solid' && checkColor(fill.bgColor)));
    if (redFont || redFill) red.add(ref);
  }
  return {
    red,
    warning: unresolved
      ? `${unresolved} cell colour(s) in the sheet could not be read, so some red cells may have been missed. Check the marks before saving.`
      : null,
  };
}

export async function parseScoreSheet(file: File): Promise<ScoreSheet> {
  const data = await file.arrayBuffer();
  // The library's style parser can throw on unusual colours; the marks are
  // still readable without styles, but then red cells can't be checked.
  let wb: XLSX.WorkBook;
  let styleFailure: string | null = null;
  try {
    wb = XLSX.read(data, { type: 'array', cellStyles: true, bookFiles: true });
  } catch {
    wb = XLSX.read(data, { type: 'array' });
    styleFailure = 'Red cells could not be checked (the cell colours in this file could not be read). Rows marked red in the sheet may have been imported; check the marks before saving.';
  }
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws || !ws['!ref']) throw new Error('The file has no data in its first sheet');
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null });
  // grid[i][j] is the cell at (origin.r + i, origin.c + j)
  const origin = XLSX.utils.decode_range(ws['!ref']).s;
  const scan: RedScan = styleFailure ? { red: new Set(), warning: styleFailure } : findRedCells(wb);
  const { red: redCells, warning } = scan;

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
    // Fully blank rows are skipped even if red: formatting often runs past the data.
    if (r.every(v => v == null || String(v).trim() === '')) continue;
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
  return { rows, errors, warning };
}
