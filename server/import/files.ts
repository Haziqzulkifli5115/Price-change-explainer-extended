// Finds and reads the legacy files. Read-only: files are only ever opened with readFile,
// nothing is written to the legacy folders.
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

export const MAX_FILE_BYTES = 20 * 1024 * 1024

export interface LegacyFile {
  /** Name used in reports and source references, e.g. "price_lists/PriceList_100001_X.xlsx". */
  ref: string
  path: string
  sha256: string
  bytes: Buffer
}

/** Reads one file after checking it is a regular file, has an allowed extension and is not too big. */
export async function readLegacyFile(path: string, ref: string, allowedExt: string[]): Promise<LegacyFile> {
  const ext = extname(path).toLowerCase()
  if (!allowedExt.includes(ext)) throw new Error(`${ref}: unexpected file type "${ext}" (allowed: ${allowedExt.join(', ')})`)
  const info = await lstat(path)
  if (info.isSymbolicLink()) throw new Error(`${ref}: symbolic links are not followed`)
  if (!info.isFile()) throw new Error(`${ref}: not a regular file`)
  if (info.size > MAX_FILE_BYTES) throw new Error(`${ref}: ${info.size} bytes is over the 20 MB limit`)
  const bytes = await readFile(path) // read-only open (flag 'r')
  return { ref, path, bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}

export const EXPORT_FILES = {
  bom: 'SAP_EXPORT_BOM.csv',
  costedBom: 'SAP_EXPORT_COSTED_BOM.csv',
  conditions: 'SAP_EXPORT_PRICE_CONDITIONS.csv',
  lfa1: 'SE16_LFA1.txt',
  mara: 'SE16_MARA.txt',
  tcurr: 'SE16_TCURR.txt',
} as const

export interface DiscoveredFiles {
  exports: Record<keyof typeof EXPORT_FILES, string>
  priceLists: { path: string, ref: string, item: string }[]
  oldBoms: { path: string, ref: string, product: string, fiscalYear: number }[]
  ignored: string[]
}

const PRICE_LIST = /^PriceList_(\d{6})_.+\.xlsx$/i
const OLD_BOM = /^OldBOM_FY(\d{4})_(\d{6})_.+\.xlsx$/i

export async function discoverFiles(exportsDir: string, companyDir: string): Promise<DiscoveredFiles> {
  const ignored: string[] = []
  const exportNames = await listDir(exportsDir, 'exports folder')
  const exports = {} as DiscoveredFiles['exports']
  for (const [k, name] of Object.entries(EXPORT_FILES) as [keyof typeof EXPORT_FILES, string][]) {
    if (!exportNames.includes(name)) throw new Error(`exports folder: required file ${name} is missing`)
    exports[k] = join(exportsDir, name)
  }
  for (const n of exportNames) if (!Object.values(EXPORT_FILES).includes(n as never) && !n.startsWith('.')) ignored.push(`exports/${n}`)

  const priceDir = join(companyDir, 'price_lists')
  const priceLists = []
  for (const n of await listDir(priceDir, 'company_files/price_lists')) {
    const m = PRICE_LIST.exec(n)
    if (m && !n.startsWith('~$')) priceLists.push({ path: join(priceDir, n), ref: `price_lists/${n}`, item: m[1]! })
    else if (!n.startsWith('.')) ignored.push(`price_lists/${n}`)
  }

  const bomDir = join(companyDir, 'Old Product Bom')
  const oldBoms = []
  for (const n of await listDir(bomDir, 'company_files/Old Product Bom')) {
    const m = OLD_BOM.exec(n)
    if (m && !n.startsWith('~$')) oldBoms.push({ path: join(bomDir, n), ref: `Old Product Bom/${n}`, fiscalYear: +m[1]!, product: m[2]! })
    else if (!n.startsWith('.')) ignored.push(`Old Product Bom/${n}`)
  }
  if (!priceLists.length) throw new Error('company_files/price_lists: no PriceList_<item>_*.xlsx files found')
  if (!oldBoms.length) throw new Error('company_files/Old Product Bom: no OldBOM_FY<year>_<product>_*.xlsx files found')
  return { exports, priceLists, oldBoms, ignored }
}

async function listDir(dir: string, label: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort()
  }
  catch {
    throw new Error(`${label} not found or not readable: ${basename(dir)}`)
  }
}
