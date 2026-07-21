/**
 * mtStatementService.ts — Prompt 36
 * Offline MT4/MT5 Statement Import Engine.
 * Parses HTML, HTM, XLS, XLSX files exported from MetaTrader.
 * 100% offline — never connects to any external service.
 */

import { read as xlsxRead, utils as xlsxUtils } from 'xlsx';
import { db, Trade, ImportBatch, StatementFormat, defaultPostTradeReview, defaultMTFAnalysis } from '../db/database';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface RawMTTrade {
  ticket: string | null;
  positionId: string | null;
  symbol: string;
  rawType: string;          // original type string: "buy", "sell", "buy limit", etc.
  volume: number | null;
  openTime: string | null;
  openPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  closeTime: string | null;
  closePrice: number | null;
  commission: number | null;
  swap: number | null;
  profit: number | null;
  comment: string | null;
  magicNumber: string | null;
  accountCurrency: string | null;
  accountName: string | null;
}

export type DuplicateAction = 'skip' | 'replace';

export interface NormalizedMTTrade {
  raw: RawMTTrade;
  symbol: string;
  direction: 'long' | 'short';
  volume: number | null;
  entryPrice: number;
  exitPrice: number | null;
  stopLoss: number;
  takeProfit: number | null;
  commission: number | null;
  swap: number | null;
  profitLoss: number | null;
  netProfitLoss: number | null; // profit + commission + swap
  openedAt: number | null;
  closedAt: number | null;
  ticket: string | null;
  positionId: string | null;
  comment: string | null;
  magicNumber: string | null;
  accountCurrency: string | null;
  result: Trade['result'];
  status: Trade['status'];
  errors: string[];
  warnings: string[];
  isDuplicate: boolean;
  duplicateTradeId: string | null;
  duplicateAction: DuplicateAction;
}

export interface FileParseResult {
  fileName: string;
  format: StatementFormat;
  trades: NormalizedMTTrade[];
  accountName: string | null;
  accountCurrency: string | null;
  statementPeriod: string | null;
  parseErrors: string[];
}

export interface ImportPreviewData {
  files: FileParseResult[];
  allTrades: NormalizedMTTrade[];   // merged, de-duped across files
  totalDetected: number;
  newTrades: number;
  duplicates: number;
  incomplete: number;               // missing entry price or symbol
  invalid: number;                  // validation errors
  dateRangeStart: number | null;
  dateRangeEnd: number | null;
  symbols: string[];
  accountCurrency: string | null;
}

export interface ImportResultData {
  batchId: string;
  imported: number;
  replaced: number;
  skipped: number;
  errors: string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Date parsing — MT uses "YYYY.MM.DD HH:MM:SS" or "YYYY-MM-DD HH:MM:SS"
// ─────────────────────────────────────────────────────────────────────────────

export function parseMTDate(val: string | null | undefined): number | null {
  if (!val) return null;
  const s = val.trim();
  if (!s) return null;

  // Try direct parse first (handles ISO formats)
  let d = new Date(s);
  if (!isNaN(d.getTime())) return d.getTime();

  // MT format: "2024.01.15 10:30:22"
  const mtFmt = s.replace(/^(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/, '$1-$2-$3T$4:$5:$6Z');
  d = new Date(mtFmt);
  if (!isNaN(d.getTime())) return d.getTime();

  // Fallback: "DD.MM.YYYY HH:MM:SS"
  const euFmt = s.replace(/^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/, '$3-$2-$1T$4:$5:$6Z');
  d = new Date(euFmt);
  if (!isNaN(d.getTime())) return d.getTime();

  return null;
}

function parseNumber(val: string | null | undefined): number | null {
  if (val === null || val === undefined || val.trim() === '' || val.trim() === '-') return null;
  const n = parseFloat(val.replace(/\s/g, '').replace(',', '.'));
  return isNaN(n) ? null : n;
}

function getDirection(rawType: string): 'long' | 'short' | null {
  const t = rawType.toLowerCase().trim();
  if (t.startsWith('buy') || t === 'long' || t === 'in' || t === 'buy stop' || t === 'buy limit') return 'long';
  if (t.startsWith('sell') || t === 'short' || t === 'out' || t === 'sell stop' || t === 'sell limit') return 'short';
  return null;
}

function isTradableEntry(rawType: string): boolean {
  const t = rawType.toLowerCase().trim();
  const skip = ['balance', 'credit', 'deposit', 'withdrawal', 'rebate', 'correction', 'dividend', 'interest'];
  return !skip.some(s => t.includes(s));
}

function computeResult(profitLoss: number | null): Trade['result'] {
  if (profitLoss === null) return 'open';
  if (profitLoss > 0) return 'win';
  if (profitLoss < 0) return 'loss';
  return 'breakeven';
}

// ─────────────────────────────────────────────────────────────────────────────
// Column map helpers
// ─────────────────────────────────────────────────────────────────────────────

type ColMap = Map<string, number[]>;

function buildColMap(headers: string[]): ColMap {
  const map: ColMap = new Map();
  headers.forEach((h, i) => {
    const key = h.toLowerCase().trim().replace(/\s+/g, ' ');
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(i);
  });
  return map;
}

function getCol(cells: string[], map: ColMap, keys: string[], occurrence = 0): string | null {
  for (const key of keys) {
    const indices = map.get(key);
    if (indices && indices[occurrence] !== undefined) {
      return cells[indices[occurrence]]?.trim() || null;
    }
    // Partial match
    for (const [k, v] of map.entries()) {
      if (k.includes(key) && v[occurrence] !== undefined) {
        return cells[v[occurrence]]?.trim() || null;
      }
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// HTML / HTM Parser (MT4 + MT5)
// ─────────────────────────────────────────────────────────────────────────────

function extractAccountInfo(doc: Document): { accountName: string | null; accountCurrency: string | null; period: string | null } {
  let accountName: string | null = null;
  let accountCurrency: string | null = null;
  let period: string | null = null;

  const allText = doc.body?.textContent || '';

  // Try to find account name from common patterns
  const nameMatch = allText.match(/Account:\s*([^\n\r]+)/i) || allText.match(/Login:\s*(\d+)/i);
  if (nameMatch) accountName = nameMatch[1].trim().substring(0, 80);

  // Currency
  const currMatch = allText.match(/Currency:\s*([A-Z]{3})/i) || allText.match(/\b(USD|EUR|GBP|JPY|CHF|CAD|AUD|NZD)\b/);
  if (currMatch) accountCurrency = currMatch[1].trim();

  // Period
  const periodMatch = allText.match(/(\d{4}\.\d{2}\.\d{2})\s*-\s*(\d{4}\.\d{2}\.\d{2})/);
  if (periodMatch) period = `${periodMatch[1]} - ${periodMatch[2]}`;

  return { accountName, accountCurrency, period };
}

function parseHTMLStatement(html: string): { trades: RawMTTrade[]; accountName: string | null; accountCurrency: string | null; period: string | null } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const info = extractAccountInfo(doc);
  const trades: RawMTTrade[] = [];

  const tables = Array.from(doc.querySelectorAll('table'));

  for (const table of tables) {
    const rows = Array.from(table.querySelectorAll('tr'));
    if (rows.length < 3) continue;

    // Find header row
    let headerRowIdx = -1;
    let colMap: ColMap = new Map();

    for (let i = 0; i < Math.min(rows.length, 10); i++) {
      const cells = Array.from(rows[i].querySelectorAll('td, th')).map(c => c.textContent?.trim() ?? '');
      const lower = cells.map(c => c.toLowerCase());

      const hasTicket = lower.some(c => c === 'ticket' || c === 'position' || c === 'deal' || c === 'order');
      const hasType = lower.some(c => c === 'type' || c === 'direction');
      const hasSymbol = lower.some(c => c === 'item' || c === 'symbol' || c === 'instrument');
      const hasPrice = lower.some(c => c.includes('price') || c === 'open');

      if (hasTicket && hasType && (hasSymbol || hasPrice)) {
        headerRowIdx = i;
        colMap = buildColMap(cells);
        break;
      }
    }

    if (headerRowIdx < 0) continue;

    for (let i = headerRowIdx + 1; i < rows.length; i++) {
      const row = rows[i];
      const cells = Array.from(row.querySelectorAll('td')).map(c => c.textContent?.trim() ?? '');
      if (cells.length < 5) continue;

      const rawType = getCol(cells, colMap, ['type', 'direction']) || '';
      if (!isTradableEntry(rawType)) continue;

      // Symbol: MT4 uses "item", MT5 uses "symbol"
      const symbol = getCol(cells, colMap, ['symbol', 'item', 'instrument']) || '';
      if (!symbol || symbol.length < 2) continue;

      // Ticket / Position
      const ticket = getCol(cells, colMap, ['ticket', 'deal', 'order']);
      const positionId = getCol(cells, colMap, ['position', 'position id']);

      // Prices — MT5 has two "price" columns (open + close)
      const openPrice = parseNumber(getCol(cells, colMap, ['open price', 'price'], 0));
      const closePrice = parseNumber(getCol(cells, colMap, ['close price', 'price'], 1)) ??
        parseNumber(getCol(cells, colMap, ['close price']));

      // Times — MT5 has two "time" columns
      const openTime = getCol(cells, colMap, ['open time', 'time'], 0);
      const closeTime = getCol(cells, colMap, ['close time', 'time'], 1) ??
        getCol(cells, colMap, ['close time']);

      const volume = parseNumber(getCol(cells, colMap, ['size', 'volume', 'lots']));
      const sl = parseNumber(getCol(cells, colMap, ['s / l', 's/l', 'sl', 'stop loss', 'stoploss']));
      const tp = parseNumber(getCol(cells, colMap, ['t / p', 't/p', 'tp', 'take profit', 'takeprofit']));
      const commission = parseNumber(getCol(cells, colMap, ['commission', 'commissions']));
      const swap = parseNumber(getCol(cells, colMap, ['swap']));
      const profit = parseNumber(getCol(cells, colMap, ['profit']));
      const comment = getCol(cells, colMap, ['comment', 'comments']);
      const magic = getCol(cells, colMap, ['magic', 'magic number', 'ea']);

      if (!symbol) continue;

      trades.push({
        ticket: ticket || positionId || null,
        positionId: positionId || null,
        symbol: symbol.toUpperCase().trim(),
        rawType,
        volume,
        openTime,
        openPrice,
        stopLoss: sl,
        takeProfit: tp,
        closeTime,
        closePrice,
        commission,
        swap,
        profit,
        comment: comment || null,
        magicNumber: magic || null,
        accountCurrency: info.accountCurrency,
        accountName: info.accountName,
      });
    }

    if (trades.length > 0) break; // Found the right table
  }

  return { trades, ...info };
}

// ─────────────────────────────────────────────────────────────────────────────
// XLSX / XLS Parser
// ─────────────────────────────────────────────────────────────────────────────

function parseXLSXStatement(buffer: ArrayBuffer): { trades: RawMTTrade[]; accountName: string | null; accountCurrency: string | null; period: string | null } {
  const workbook = xlsxRead(buffer, { type: 'array', cellDates: false });
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const rows: string[][] = xlsxUtils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' }) as string[][];

  let accountName: string | null = null;
  let accountCurrency: string | null = null;
  let period: string | null = null;

  // Scan first few rows for account info
  for (let i = 0; i < Math.min(rows.length, 8); i++) {
    const text = rows[i].join(' ');
    if (!accountName) {
      const m = text.match(/Account:\s*([^\s,]+)/i) || text.match(/Login:\s*(\d+)/i);
      if (m) accountName = m[1].trim();
    }
    if (!accountCurrency) {
      const m = text.match(/Currency:\s*([A-Z]{3})/i) || text.match(/\b(USD|EUR|GBP|JPY|CHF|CAD|AUD|NZD)\b/);
      if (m) accountCurrency = m[1].trim();
    }
    if (!period) {
      const m = text.match(/(\d{4}[.\-]\d{2}[.\-]\d{2})\s*[-–]\s*(\d{4}[.\-]\d{2}[.\-]\d{2})/);
      if (m) period = `${m[1]} - ${m[2]}`;
    }
  }

  const trades: RawMTTrade[] = [];
  let headerRowIdx = -1;
  let colMap: ColMap = new Map();

  // Find header row
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const cells = rows[i].map(c => String(c ?? '').trim());
    const lower = cells.map(c => c.toLowerCase());

    const hasTicket = lower.some(c => c === 'ticket' || c === 'position' || c === 'deal');
    const hasType = lower.some(c => c === 'type' || c === 'direction');
    const hasSymbol = lower.some(c => c === 'item' || c === 'symbol' || c === 'instrument');

    if (hasTicket && hasType && hasSymbol) {
      headerRowIdx = i;
      colMap = buildColMap(cells);
      break;
    }
  }

  if (headerRowIdx < 0) return { trades, accountName, accountCurrency, period };

  for (let i = headerRowIdx + 1; i < rows.length; i++) {
    const cells = rows[i].map(c => String(c ?? '').trim());
    if (cells.every(c => !c)) continue;

    const rawType = getCol(cells, colMap, ['type', 'direction']) || '';
    if (!isTradableEntry(rawType)) continue;

    const symbol = getCol(cells, colMap, ['symbol', 'item', 'instrument']) || '';
    if (!symbol || symbol.length < 2) continue;

    const ticket = getCol(cells, colMap, ['ticket', 'deal']);
    const positionId = getCol(cells, colMap, ['position', 'position id']);
    const openPrice = parseNumber(getCol(cells, colMap, ['open price', 'price'], 0));
    const closePrice = parseNumber(getCol(cells, colMap, ['close price', 'price'], 1)) ??
      parseNumber(getCol(cells, colMap, ['close price']));
    const openTime = getCol(cells, colMap, ['open time', 'time'], 0);
    const closeTime = getCol(cells, colMap, ['close time', 'time'], 1) ??
      getCol(cells, colMap, ['close time']);
    const volume = parseNumber(getCol(cells, colMap, ['size', 'volume', 'lots']));
    const sl = parseNumber(getCol(cells, colMap, ['s / l', 's/l', 'sl', 'stop loss']));
    const tp = parseNumber(getCol(cells, colMap, ['t / p', 't/p', 'tp', 'take profit']));
    const commission = parseNumber(getCol(cells, colMap, ['commission']));
    const swap = parseNumber(getCol(cells, colMap, ['swap']));
    const profit = parseNumber(getCol(cells, colMap, ['profit']));
    const comment = getCol(cells, colMap, ['comment', 'comments']);
    const magic = getCol(cells, colMap, ['magic', 'magic number']);

    trades.push({
      ticket: ticket || positionId || null,
      positionId: positionId || null,
      symbol: symbol.toUpperCase().trim(),
      rawType,
      volume,
      openTime,
      openPrice,
      stopLoss: sl,
      takeProfit: tp,
      closeTime,
      closePrice,
      commission,
      swap,
      profit,
      comment: comment || null,
      magicNumber: magic || null,
      accountCurrency,
      accountName,
    });
  }

  return { trades, accountName, accountCurrency, period };
}

// ─────────────────────────────────────────────────────────────────────────────
// Normalize raw MT trade → internal format
// ─────────────────────────────────────────────────────────────────────────────

function normalizeTrade(raw: RawMTTrade): NormalizedMTTrade {
  const errors: string[] = [];
  const warnings: string[] = [];

  const direction = getDirection(raw.rawType);
  if (!direction) errors.push(`نوع ناشناخته: "${raw.rawType}"`);

  if (!raw.openPrice) errors.push('قیمت ورود موجود نیست');
  if (!raw.symbol) errors.push('نماد موجود نیست');

  if (!raw.openTime) warnings.push('زمان ورود موجود نیست');
  if (!raw.closePrice) warnings.push('قیمت خروج موجود نیست');
  if (!raw.volume) warnings.push('حجم موجود نیست');

  const profitLoss = raw.profit;
  const netProfitLoss = (raw.profit ?? 0) + (raw.commission ?? 0) + (raw.swap ?? 0);
  const isClosed = raw.closePrice !== null && raw.closeTime !== null;

  return {
    raw,
    symbol: (raw.symbol || '').toUpperCase().trim(),
    direction: direction ?? 'long',
    volume: raw.volume,
    entryPrice: raw.openPrice ?? 0,
    exitPrice: raw.closePrice,
    stopLoss: raw.stopLoss ?? 0,
    takeProfit: raw.takeProfit,
    commission: raw.commission,
    swap: raw.swap,
    profitLoss,
    netProfitLoss: isClosed ? netProfitLoss : null,
    openedAt: parseMTDate(raw.openTime),
    closedAt: parseMTDate(raw.closeTime),
    ticket: raw.ticket,
    positionId: raw.positionId,
    comment: raw.comment,
    magicNumber: raw.magicNumber,
    accountCurrency: raw.accountCurrency,
    result: isClosed ? computeResult(profitLoss) : 'open',
    status: isClosed ? 'closed' : 'open',
    errors,
    warnings,
    isDuplicate: false,
    duplicateTradeId: null,
    duplicateAction: 'skip',
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Duplicate detection — multi-signal approach
// ─────────────────────────────────────────────────────────────────────────────

function buildDupKey(t: NormalizedMTTrade): string {
  const ts = t.openedAt ? Math.floor(t.openedAt / 60000) : 0;
  const price = t.entryPrice.toFixed(5);
  return `${t.symbol}|${t.direction}|${price}|${ts}`;
}

async function detectDuplicates(trades: NormalizedMTTrade[]): Promise<NormalizedMTTrade[]> {
  const existing = await db.trades.toArray();

  // Also detect cross-file duplicates
  const seenKeys = new Set<string>();

  return trades.map(trade => {
    // 1. Check against existing DB trades
    for (const ex of existing) {
      // Ticket match (fastest)
      if (trade.ticket && ex.ticket && trade.ticket === ex.ticket && trade.symbol === ex.symbol) {
        return { ...trade, isDuplicate: true, duplicateTradeId: ex.id };
      }

      // Multi-signal: symbol + direction + entry time (±1 min) + entry price (±0.01%)
      const sameSymbol = ex.symbol === trade.symbol;
      const sameDir = ex.direction === trade.direction;
      const sameEntry = trade.entryPrice > 0 && Math.abs(ex.entryPrice - trade.entryPrice) < trade.entryPrice * 0.0001;
      const sameTime = trade.openedAt !== null && Math.abs(ex.openedAt - (trade.openedAt ?? 0)) < 60_000;
      const samePL = trade.profitLoss !== null && ex.profitLoss !== null &&
        Math.abs((ex.profitLoss ?? 0) - (trade.profitLoss ?? 0)) < 0.01;

      if (sameSymbol && sameDir && sameEntry && sameTime) {
        return { ...trade, isDuplicate: true, duplicateTradeId: ex.id };
      }
      if (sameSymbol && sameDir && sameEntry && samePL) {
        return { ...trade, isDuplicate: true, duplicateTradeId: ex.id };
      }
    }

    // 2. Check for cross-file duplicates in current batch
    const key = buildDupKey(trade);
    if (seenKeys.has(key)) {
      return { ...trade, isDuplicate: true, duplicateTradeId: null };
    }
    seenKeys.add(key);
    return trade;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Session auto-detection
// ─────────────────────────────────────────────────────────────────────────────

function detectSession(openedAt: number | null): string | null {
  if (!openedAt) return null;
  const d = new Date(openedAt);
  const hour = d.getUTCHours();
  // UTC hours: Asian 0-8, London 7-16, NY 12-21, Overlap 12-16
  if (hour >= 0 && hour < 7) return 'asian';
  if (hour >= 7 && hour < 12) return 'london';
  if (hour >= 12 && hour < 16) return 'overlap';
  if (hour >= 16 && hour < 21) return 'newyork';
  return 'other';
}

// ─────────────────────────────────────────────────────────────────────────────
// File parsing dispatcher
// ─────────────────────────────────────────────────────────────────────────────

export function getFileFormat(file: File): StatementFormat | null {
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext === 'html' || ext === 'htm') return ext as StatementFormat;
  if (ext === 'xlsx') return 'xlsx';
  if (ext === 'xls') return 'xls';
  return null;
}

async function parseFile(file: File): Promise<FileParseResult> {
  const format = getFileFormat(file);
  const parseErrors: string[] = [];

  if (!format) {
    return {
      fileName: file.name,
      format: 'html',
      trades: [],
      accountName: null,
      accountCurrency: null,
      statementPeriod: null,
      parseErrors: [`فرمت فایل پشتیبانی نمی‌شود: ${file.name}`],
    };
  }

  try {
    let rawTrades: RawMTTrade[];
    let accountName: string | null = null;
    let accountCurrency: string | null = null;
    let statementPeriod: string | null = null;

    if (format === 'html' || format === 'htm') {
      const text = await file.text();
      const result = parseHTMLStatement(text);
      rawTrades = result.trades;
      accountName = result.accountName;
      accountCurrency = result.accountCurrency;
      statementPeriod = result.period;
    } else {
      const buffer = await file.arrayBuffer();
      const result = parseXLSXStatement(buffer);
      rawTrades = result.trades;
      accountName = result.accountName;
      accountCurrency = result.accountCurrency;
      statementPeriod = result.period;
    }

    if (rawTrades.length === 0) {
      parseErrors.push(`هیچ معامله‌ای در فایل یافت نشد. فرمت ممکن است پشتیبانی نشود.`);
    }

    const normalized = rawTrades.map(normalizeTrade);

    return {
      fileName: file.name,
      format,
      trades: normalized,
      accountName,
      accountCurrency,
      statementPeriod,
      parseErrors,
    };
  } catch (e) {
    return {
      fileName: file.name,
      format,
      trades: [],
      accountName: null,
      accountCurrency: null,
      statementPeriod: null,
      parseErrors: [`خطا در پارس فایل: ${e instanceof Error ? e.message : String(e)}`],
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

/** Parse files and build a full import preview (no DB writes). */
export async function buildImportPreview(files: File[]): Promise<ImportPreviewData> {
  const results: FileParseResult[] = [];

  for (const file of files) {
    const r = await parseFile(file);
    results.push(r);
  }

  // Merge all trades
  let allTrades: NormalizedMTTrade[] = results.flatMap(r => r.trades);

  // Run duplicate detection
  allTrades = await detectDuplicates(allTrades);

  // Compute stats
  const validTrades = allTrades.filter(t => t.errors.length === 0);
  const dateRange = validTrades
    .map(t => t.openedAt)
    .filter((ts): ts is number => ts !== null)
    .sort((a, b) => a - b);

  const symbols = [...new Set(allTrades.map(t => t.symbol).filter(Boolean))].sort();

  const currencies = results.map(r => r.accountCurrency).filter(Boolean);
  const accountCurrency = currencies[0] ?? null;

  return {
    files: results,
    allTrades,
    totalDetected: allTrades.length,
    newTrades: allTrades.filter(t => !t.isDuplicate && t.errors.length === 0).length,
    duplicates: allTrades.filter(t => t.isDuplicate).length,
    incomplete: allTrades.filter(t => t.warnings.length > 0 && t.errors.length === 0).length,
    invalid: allTrades.filter(t => t.errors.length > 0).length,
    dateRangeStart: dateRange[0] ?? null,
    dateRangeEnd: dateRange[dateRange.length - 1] ?? null,
    symbols,
    accountCurrency,
  };
}

/** Execute the import — writes to DB. */
export async function executeMTImport(
  preview: ImportPreviewData,
  options: {
    duplicateAction: DuplicateAction;
    skipInvalid: boolean;
    statementTimezone: string;
  },
): Promise<ImportResultData> {
  const batchId = crypto.randomUUID();
  const now = Date.now();

  let imported = 0;
  let replaced = 0;
  let skipped = 0;
  const errors: string[] = [];

  // Apply duplicate action to all duplicates
  const trades = preview.allTrades.map(t =>
    t.isDuplicate ? { ...t, duplicateAction: options.duplicateAction } : t,
  );

  for (const trade of trades) {
    if (trade.errors.length > 0 && options.skipInvalid) {
      skipped++;
      continue;
    }

    if (trade.isDuplicate) {
      if (trade.duplicateAction === 'skip') {
        skipped++;
        continue;
      }
      // Replace: delete old
      if (trade.duplicateTradeId) {
        await db.trades.delete(trade.duplicateTradeId);
        replaced++;
      }
    }

    try {
      const tradeId = crypto.randomUUID();
      const tradeData: Trade = {
        id: tradeId,
        sessionId: null,
        strategyId: null,
        symbol: trade.symbol,
        market: null,
        direction: trade.direction,
        entryPrice: trade.entryPrice,
        exitPrice: trade.exitPrice,
        stopLoss: trade.stopLoss,
        takeProfit: trade.takeProfit,
        positionSize: trade.volume,
        riskPercentage: null,
        riskAmount: null,
        rMultiple: null,
        result: trade.result,
        profitLoss: trade.profitLoss,
        fees: trade.commission !== null ? (trade.commission + (trade.swap ?? 0)) : null,
        status: trade.status,
        openedAt: trade.openedAt ?? now,
        closedAt: trade.closedAt,
        reasonForExit: null,
        emotions: '[]',
        emotionNotes: null,
        notes: trade.comment ? `کامنت MT: ${trade.comment}` : null,
        screenshots: '[]',
        adherenceScore: null,
        adherenceRating: null,
        adherenceNotes: null,
        review: JSON.stringify({ didWell: '', didWrong: '', learned: '', wouldTakeAgain: null, validSetup: null }),
        postTradeReview: JSON.stringify(defaultPostTradeReview),
        tags: '["imported"]',
        createdAt: now,
        liveMonitoring: null,
        plannedEntry: null,
        plannedSL: null,
        plannedTP: null,
        plannedRR: null,
        plannedRisk: null,
        plannedPositionSize: null,
        tradingSession: detectSession(trade.openedAt),
        setupType: null,
        timezone: options.statementTimezone || null,
        entryReason: null,
        lesson: null,
        slMoved: null,
        tpMoved: null,
        partialClose: null,
        addedToPosition: null,
        reducedPosition: null,
        manualExit: null,
        managementReason: null,
        mtfAnalysis: JSON.stringify(defaultMTFAnalysis),
        // MT-specific fields
        ticket: trade.ticket,
        positionId: trade.positionId,
        commission: trade.commission,
        swap: trade.swap,
        magicNumber: trade.magicNumber,
        accountCurrency: trade.accountCurrency,
        importBatchId: batchId,
        importSourceFile: preview.files.find(f => f.trades.includes(trade))?.fileName ?? null,
        importedAt: now,
        isImported: true,
      };

      await db.trades.add(tradeData);
      imported++;
    } catch (e) {
      errors.push(`خطا در ذخیره ${trade.symbol}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // Record import batch
  const firstFile = preview.files[0];
  const batch: ImportBatch = {
    id: batchId,
    fileName: preview.files.map(f => f.fileName).join(', '),
    format: firstFile?.format ?? 'html',
    importedAt: now,
    tradeCount: preview.totalDetected,
    newTrades: imported,
    duplicates: preview.duplicates,
    replaced,
    skipped,
    errorCount: errors.length,
    dateRangeStart: preview.dateRangeStart,
    dateRangeEnd: preview.dateRangeEnd,
    symbols: JSON.stringify(preview.symbols),
    accountCurrency: preview.accountCurrency,
    accountName: firstFile?.accountName ?? null,
    statementTimezone: options.statementTimezone || null,
    notes: null,
  };

  await db.importBatches.add(batch);

  return { batchId, imported, replaced, skipped, errors };
}

/** Get import history, newest first. */
export async function getImportHistory(): Promise<ImportBatch[]> {
  return db.importBatches.orderBy('importedAt').reverse().toArray();
}

/** Delete an import batch and all its associated trades. */
export async function deleteImportBatch(batchId: string): Promise<void> {
  await db.trades.where('importBatchId').equals(batchId).delete();
  await db.importBatches.delete(batchId);
}
