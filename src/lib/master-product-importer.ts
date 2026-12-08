import * as XLSX from 'xlsx';
import { extractPackagingFactor, parseValor } from '@/lib/inventory-importer';

export interface ParsedMasterProduct {
  sku: string;
  barcode: string | null;
  description: string;
  boxCost: number;
  packQuantity: number;
  unitCostCalculated: number;
  location: string | null;
}

function normalizeHeader(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function sanitizeCode(value: unknown): string {
  const str = String(value ?? '').trim();
  if (!str) return '';
  const upper = str.toUpperCase();
  if (upper === 'NULL' || upper === 'SINCODIGO' || upper === 'N/A' || str === '-') {
    return '';
  }
  return str;
}

/**
 * Parsea una matriz de filas (desde Excel .xlsx/.xls o CSV) a productos maestros.
 * Soporta formatos tipo COSTO.xlsx (`Cód.Id`, `Cod. Barra`, `Descripción`, `Costo Prom.`, `PVP`)
 * y formatos de catálogo general (`SKU`, `Producto`, `Valor`, `Factor`, `Ubicación`).
 */
export function parseMasterProductsMatrix(rawRows: unknown[][]): ParsedMasterProduct[] {
  if (!rawRows || rawRows.length === 0) return [];

  let headerIdx = -1;
  let skuCol = -1;
  let barcodeCol = -1;
  let descCol = -1;
  let boxCostCol = -1;
  let unitCostCol = -1;
  let packCol = -1;
  let locationCol = -1;

  const maxScan = Math.min(rawRows.length, 25);
  for (let r = 0; r < maxScan; r++) {
    const row = rawRows[r];
    if (!Array.isArray(row) || row.length === 0) continue;

    let tmpSku = -1;
    let tmpBarcode = -1;
    let tmpDesc = -1;
    let tmpBoxCost = -1;
    let tmpUnitCost = -1;
    let tmpPack = -1;
    let tmpLocation = -1;

    for (let c = 0; c < row.length; c++) {
      const h = normalizeHeader(row[c]);
      if (!h) continue;

      if (
        tmpSku === -1 &&
        (h === 'cod id' ||
          h === 'codid' ||
          h === 'codigo interno' ||
          h === 'cod interno' ||
          h === 'sku' ||
          h === 'id' ||
          h === 'codigo')
      ) {
        tmpSku = c;
      } else if (
        tmpBarcode === -1 &&
        (h.includes('barra') || h === 'ean' || h === 'upc' || h === 'barcode')
      ) {
        tmpBarcode = c;
      } else if (
        tmpDesc === -1 &&
        (h.includes('descrip') || h.includes('producto') || h === 'nombre' || h === 'articulo' || h === 'item')
      ) {
        tmpDesc = c;
      } else if (
        tmpUnitCost === -1 &&
        (h.includes('costo prom') || h.includes('costo unit') || h === 'costo' || h === 'cost')
      ) {
        tmpUnitCost = c;
      } else if (
        tmpBoxCost === -1 &&
        (h === 'pvp' || h.includes('valor') || h.includes('precio') || h.includes('caja'))
      ) {
        tmpBoxCost = c;
      } else if (
        tmpPack === -1 &&
        (h.includes('factor') || h.includes('empaque') || h.includes('pack') || h.includes('fraccion'))
      ) {
        tmpPack = c;
      } else if (
        tmpLocation === -1 &&
        (h.includes('ubicac') || h.includes('location') || h.includes('bodega') || h.includes('estante'))
      ) {
        tmpLocation = c;
      }
    }

    if (tmpDesc !== -1 && (tmpSku !== -1 || tmpBarcode !== -1)) {
      headerIdx = r;
      skuCol = tmpSku;
      barcodeCol = tmpBarcode;
      descCol = tmpDesc;
      boxCostCol = tmpBoxCost;
      unitCostCol = tmpUnitCost;
      packCol = tmpPack;
      locationCol = tmpLocation;
      break;
    }
  }

  if (headerIdx === -1) return [];

  const deduped = new Map<string, ParsedMasterProduct>();

  for (let i = headerIdx + 1; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (!Array.isArray(row) || row.length === 0) continue;

    const firstCell = String(row[0] ?? '').toLowerCase().trim();
    if (
      firstCell.includes('.rpt') ||
      firstCell.includes('página') ||
      firstCell.includes('pagina') ||
      firstCell.includes('inventarioalfabetico')
    ) {
      continue;
    }

    const rawSku = skuCol !== -1 ? sanitizeCode(row[skuCol]) : '';
    const rawBarcode = barcodeCol !== -1 ? sanitizeCode(row[barcodeCol]) : '';
    const description = descCol !== -1 ? String(row[descCol] ?? '').trim() : '';

    const sku = rawSku || rawBarcode;
    if (!sku || !description) continue;

    const explicitPack =
      packCol !== -1 ? parseInt(String(row[packCol] ?? '').replace(/[^\d]/g, ''), 10) : NaN;
    const detectedFactor = extractPackagingFactor(description).factor;
    const packQuantity =
      !Number.isNaN(explicitPack) && explicitPack > 0
        ? explicitPack
        : detectedFactor && detectedFactor > 0
        ? detectedFactor
        : 1;

    const parsedBoxCost = boxCostCol !== -1 ? parseValor(row[boxCostCol]) : 0;
    const parsedUnitCost = unitCostCol !== -1 ? parseValor(row[unitCostCol]) : 0;

    let boxCost = parsedBoxCost;
    let unitCostCalculated = parsedUnitCost;

    if (boxCost === 0 && unitCostCalculated > 0) {
      boxCost = Number((unitCostCalculated * packQuantity).toFixed(2));
    } else if (unitCostCalculated === 0 && boxCost > 0) {
      unitCostCalculated = Number((boxCost / packQuantity).toFixed(4));
    }

    const location =
      locationCol !== -1 ? String(row[locationCol] ?? '').trim() || null : null;

    deduped.set(sku.toLowerCase(), {
      sku: sku.slice(0, 100),
      barcode: (rawBarcode || rawSku || '').slice(0, 100) || null,
      description,
      boxCost: Number(boxCost.toFixed(2)),
      packQuantity,
      unitCostCalculated: Number(unitCostCalculated.toFixed(4)),
      location: location ? location.slice(0, 100) : null,
    });
  }

  return Array.from(deduped.values());
}

export function parseMasterProductsBuffer(buffer: ArrayBuffer): ParsedMasterProduct[] {
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];
  const worksheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1 });
  return parseMasterProductsMatrix(rawRows);
}

export function parseMasterProductsCSV(csvText: string): ParsedMasterProduct[] {
  const workbook = XLSX.read(csvText, { type: 'string' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];
  const worksheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1 });
  return parseMasterProductsMatrix(rawRows);
}
