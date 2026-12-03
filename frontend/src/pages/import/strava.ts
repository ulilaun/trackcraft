// Strava-Massenexport im Browser lesen (Issue #98, RFC-0008 Abschnitt 8.3): das ZIP unverändert annehmen,
// `activities.csv` auswerten und die Aktivitätsdateien einzeln hochladen. Das ZIP kommt nie ganz in den Speicher:
// Inhaltsverzeichnis und Einträge werden per `Blob.slice` gelesen, Einträge mit `DecompressionStream` entpackt.
// Die einzeln gepackten `.fit.gz`/`.gpx.gz` gehen gepackt zum Backend, das sie selbst entpackt.

// ---------------------------------------------------------------------------------------------------------
// ZIP

export interface ZipEntry {
  name: string;
  /** 0 = gespeichert, 8 = deflate */
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

async function bytes(blob: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

function big(v: DataView, at: number): number {
  return Number(v.getBigUint64(at, true));
}

/** Inhaltsverzeichnis eines ZIP (auch ZIP64); `null`, wenn die Datei kein ZIP ist. */
export async function readZip(blob: Blob): Promise<ZipEntry[] | null> {
  // Ende des Verzeichnisses: höchstens 64 KiB Kommentar plus 22 Byte
  const tailStart = Math.max(0, blob.size - 0xffff - 22);
  const tail = await bytes(blob, tailStart, blob.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);
  if ((count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) && eocd >= 20) {
    const loc = eocd - 20;
    if (tail.getUint32(loc, true) === ZIP64_LOCATOR) {
      const at = big(tail, loc + 8);
      const z = await bytes(blob, at, at + 56);
      if (z.getUint32(0, true) !== ZIP64_EOCD) return null;
      count = big(z, 32);
      cdSize = big(z, 40);
      cdOffset = big(z, 48);
    }
  }
  const cd = await bytes(blob, cdOffset, cdOffset + cdSize);
  const decoder = new TextDecoder();
  const out: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== CENTRAL) return null;
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    let compressedSize = cd.getUint32(p + 20, true);
    let size = cd.getUint32(p + 24, true);
    let localOffset = cd.getUint32(p + 42, true);
    const name = decoder.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
    // ZIP64-Zusatzfeld: nur die Werte, die im Eintrag 0xffffffff sind, in fester Reihenfolge
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = cd.getUint16(e, true);
      const len = cd.getUint16(e + 2, true);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) {
          size = big(cd, q);
          q += 8;
        }
        if (compressedSize === 0xffffffff) {
          compressedSize = big(cd, q);
          q += 8;
        }
        if (localOffset === 0xffffffff) localOffset = big(cd, q);
      }
      e += 4 + len;
    }
    out.push({ name, method: cd.getUint16(p + 10, true), compressedSize, size, localOffset });
    p = extraEnd + commentLen;
  }
  return out;
}

async function inflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(c) {
      c.enqueue(data);
      c.close();
    },
  });
  const stream = input.pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Inhalt eines Eintrags; gespeichert oder deflate, sonst Fehler. */
export async function extract(blob: Blob, entry: ZipEntry): Promise<Uint8Array<ArrayBuffer>> {
  const head = await bytes(blob, entry.localOffset, entry.localOffset + 30);
  if (head.getUint32(0, true) !== LOCAL) throw new Error(`ZIP: lokaler Kopf von ${entry.name} fehlt`);
  const start = entry.localOffset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const raw = new Uint8Array(await blob.slice(start, start + entry.compressedSize).arrayBuffer());
  if (entry.method === 0) return raw;
  if (entry.method === 8) return inflate(raw);
  throw new Error(`ZIP: Verfahren ${entry.method} von ${entry.name} wird nicht unterstützt`);
}

// ---------------------------------------------------------------------------------------------------------
// CSV

/** CSV nach RFC 4180: Felder in Anführungszeichen mit `""` und Zeilenumbrüchen, Zeilenende CRLF oder LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------------------
// activities.csv

/** Angaben einer Aktivität aus `activities.csv`. */
export interface StravaActivity {
  type: string;
  name: string;
  description: string;
}

export interface StravaCsv {
  /** je Dateiname ohne Ordner, z. B. `16726696527.fit.gz` */
  byFile: Map<string, StravaActivity>;
  /** Zeilen ohne Datei (manuell eingetragene Aktivitäten) */
  withoutFile: number;
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Liest `activities.csv`; bei doppelten Spaltennamen gilt die erste Spalte. `null` ohne Spalte `Filename`. */
export function readActivitiesCsv(text: string): StravaCsv | null {
  const [header, ...rows] = parseCsv(text);
  if (!header) return null;
  const col = (name: string) => header.indexOf(name);
  const file = col("Filename");
  if (file < 0) return null;
  const [type, name, description] = [col("Activity Type"), col("Activity Name"), col("Activity Description")];
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");
  const byFile = new Map<string, StravaActivity>();
  let withoutFile = 0;
  for (const r of rows) {
    if (r.length === 1 && r[0] === "") continue;
    const f = cell(r, file);
    if (!f) {
      withoutFile++;
      continue;
    }
    byFile.set(baseName(f), { type: cell(r, type), name: cell(r, name), description: cell(r, description) });
  }
  return { byFile, withoutFile };
}

/** Grenzen des Backends für Titel und Beschreibung (Zeichen). */
const TITLE_MAX = 255;
const DESCRIPTION_MAX = 10_000;

function cut(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join("") : s;
}

/** Textteile des Uploads zu einer Aktivität (RFC-0003, `POST /activities/import`). */
export function uploadFields(a: StravaActivity | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!a) return out;
  if (a.type) out.source_sport = cut(`strava:${a.type}`, 64);
  if (a.name) out.title = cut(a.name, TITLE_MAX);
  if (a.description) out.description = cut(a.description, DESCRIPTION_MAX);
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Dateien für den Upload

/** Eine Datei für den Upload; der Inhalt wird erst beim Hochladen geladen (ZIP-Einträge). */
export interface UploadItem {
  name: string;
  size: number;
  load: () => Promise<File>;
  fields: Record<string, string>;
}

/** Zusammenfassung eines erkannten Strava-Exports. */
export interface StravaSummary {
  /** Aktivitätsdateien, die hochgeladen werden */
  files: number;
  /** TCX, liest TrackCraft nicht */
  tcx: number;
  /** Aktivitäten ohne Datei */
  withoutFile: number;
}

const ACTIVITY = /\.(fit|gpx)(\.gz)?$/i;
const TCX = /\.tcx(\.gz)?$/i;

function plain(file: File): UploadItem {
  return { name: file.name, size: file.size, load: async () => file, fields: {} };
}

/**
 * Bereitet abgelegte Dateien auf: Ein Strava-Export als ZIP wird in seine Aktivitäten zerlegt; liegt
 * `activities.csv` lose dabei (entpackter Export), bekommen die übrigen Dateien ihre Angaben daraus.
 * Andere Dateien, auch andere ZIPs, gehen unverändert weiter (die Vorprüfung weist ZIPs ab).
 */
export async function expandFiles(files: File[]): Promise<{ items: UploadItem[]; strava: StravaSummary | null }> {
  const items: UploadItem[] = [];
  let strava: StravaSummary | null = null;
  const add = (s: StravaSummary) => {
    strava = strava ? { files: strava.files + s.files, tcx: strava.tcx + s.tcx, withoutFile: strava.withoutFile + s.withoutFile } : s;
  };

  const looseCsv = files.find((f) => f.name.toLowerCase() === "activities.csv");
  const csv = looseCsv ? readActivitiesCsv(await looseCsv.text()) : null;
  let looseActivities = 0;

  for (const file of files) {
    if (file === looseCsv && csv) continue;
    if (/\.zip$/i.test(file.name)) {
      const zip = await expandZip(file);
      if (zip) {
        items.push(...zip.items);
        add(zip.summary);
        continue;
      }
    }
    if (csv && TCX.test(file.name)) {
      add({ files: 0, tcx: 1, withoutFile: 0 });
      continue;
    }
    const item = plain(file);
    if (csv) item.fields = uploadFields(csv.byFile.get(file.name));
    if (ACTIVITY.test(file.name)) looseActivities++;
    items.push(item);
  }
  if (csv) add({ files: looseActivities, tcx: 0, withoutFile: csv.withoutFile });
  return { items, strava };
}

/** Zerlegt ein Strava-Export-ZIP; `null`, wenn es kein lesbares ZIP mit `activities.csv` ist. */
async function expandZip(file: File): Promise<{ items: UploadItem[]; summary: StravaSummary } | null> {
  let entries: ZipEntry[] | null;
  try {
    entries = await readZip(file);
  } catch {
    return null;
  }
  const csvEntry = entries?.find((e) => e.name === "activities.csv" || e.name.endsWith("/activities.csv"));
  if (!entries || !csvEntry) return null;
  const prefix = csvEntry.name.slice(0, csvEntry.name.length - "activities.csv".length);
  const csv = readActivitiesCsv(new TextDecoder().decode(await extract(file, csvEntry)));
  if (!csv) return null;

  const items: UploadItem[] = [];
  let tcx = 0;
  for (const e of entries) {
    if (!e.name.startsWith(`${prefix}activities/`) || e.name.endsWith("/")) continue;
    const name = baseName(e.name);
    if (TCX.test(name)) {
      tcx++;
      continue;
    }
    if (!ACTIVITY.test(name)) continue;
    items.push({
      name,
      size: e.size,
      load: async () => new File([await extract(file, e)], name),
      fields: uploadFields(csv.byFile.get(name)),
    });
  }
  return { items, summary: { files: items.length, tcx, withoutFile: csv.withoutFile } };
}
