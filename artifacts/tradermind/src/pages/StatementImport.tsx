/**
 * StatementImport.tsx — Prompt 36
 * Offline MT4/MT5 Statement Import Engine UI.
 * Multi-step wizard: Upload → Preview → Options → Confirm → Done
 * + Import History tab.
 */

import { useState, useRef, useCallback } from 'react';
import { useLocation } from 'wouter';
import {
  buildImportPreview, executeMTImport, getImportHistory, deleteImportBatch,
  getFileFormat, ImportPreviewData, ImportResultData, NormalizedMTTrade,
} from '../services/mtStatementService';
import { ImportBatch } from '../db/database';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../components/ui/card';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { Alert, AlertDescription } from '../components/ui/alert';
import { Progress } from '../components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import {
  Upload, ArrowLeft, ArrowRight, CheckCircle2, AlertTriangle, XCircle,
  FileText, FileSpreadsheet, Clock, TrendingUp, RefreshCcw, Trash2,
  Calendar, BarChart2, Globe, ChevronDown, ChevronUp, Info, ShieldCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { useEffect } from 'react';

// ─────────────────────────────────────────────────────────────────────────────
// Types & helpers
// ─────────────────────────────────────────────────────────────────────────────

type Step = 'upload' | 'preview' | 'options' | 'importing' | 'done';

function fmt(ts: number | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('fa-IR', { year: 'numeric', month: 'short', day: 'numeric' });
}

function fmtDatetime(ts: number | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('fa-IR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const ACCEPTED_TYPES = '.html,.htm,.xls,.xlsx';
const TIMEZONES = [
  { value: 'UTC', label: 'UTC+0 (بروکرهای اکثر اروپایی)' },
  { value: 'UTC+2', label: 'UTC+2 (EET — اروپای شرقی)' },
  { value: 'UTC+3', label: 'UTC+3 (مسکو / ایران تابستان)' },
  { value: 'UTC+3:30', label: 'UTC+3:30 (ایران — وقت رسمی)' },
  { value: 'UTC+4:30', label: 'UTC+4:30 (ایران — وقت تابستانی)' },
  { value: 'UTC+5', label: 'UTC+5 (پاکستان)' },
  { value: 'UTC-5', label: 'UTC-5 (EST — نیویورک)' },
  { value: 'UTC-8', label: 'UTC-8 (PST — لس‌آنجلس)' },
];

function FileIcon({ format }: { format: string }) {
  if (format === 'xls' || format === 'xlsx') {
    return <FileSpreadsheet className="w-5 h-5 text-emerald-500 shrink-0" />;
  }
  return <FileText className="w-5 h-5 text-blue-500 shrink-0" />;
}

function TradeStatusBadge({ trade }: { trade: NormalizedMTTrade }) {
  if (trade.errors.length > 0)
    return <Badge variant="destructive" className="text-[10px]">خطا</Badge>;
  if (trade.isDuplicate)
    return <Badge className="text-[10px] bg-amber-500/20 text-amber-500 border-0">تکراری</Badge>;
  if (trade.warnings.length > 0)
    return <Badge className="text-[10px] bg-blue-500/20 text-blue-500 border-0">ناقص</Badge>;
  return <Badge className="text-[10px] bg-emerald-500/20 text-emerald-500 border-0">جدید</Badge>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Steps bar
// ─────────────────────────────────────────────────────────────────────────────

const STEPS: { id: Step; label: string }[] = [
  { id: 'upload', label: 'انتخاب فایل' },
  { id: 'preview', label: 'پیش‌نمایش' },
  { id: 'options', label: 'تنظیمات' },
  { id: 'done', label: 'نتیجه' },
];

function StepBar({ current }: { current: Step }) {
  const idx = STEPS.findIndex(s => s.id === current);
  if (current === 'importing') return null;
  return (
    <div className="flex items-center gap-1 flex-wrap">
      {STEPS.map((s, i) => (
        <div key={s.id} className="flex items-center gap-1">
          <div className={`text-xs px-2.5 py-1 rounded-full font-medium transition-all ${
            i < idx ? 'bg-emerald-500/15 text-emerald-500' :
            i === idx ? 'bg-primary/15 text-primary' :
            'bg-muted/30 text-muted-foreground'
          }`}>
            {i < idx && <CheckCircle2 className="w-3 h-3 inline ml-1" />}
            {s.label}
          </div>
          {i < STEPS.length - 1 && <div className="w-4 h-px bg-border" />}
        </div>
      ))}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Stat card
// ─────────────────────────────────────────────────────────────────────────────

function StatCard({ label, value, color }: { label: string; value: number | string; color?: string }) {
  return (
    <div className="p-3 rounded-xl bg-muted/20 border border-border/50 text-center">
      <div className={`text-2xl font-bold tabular-nums ${color ?? ''}`}>{value}</div>
      <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Import History
// ─────────────────────────────────────────────────────────────────────────────

function ImportHistory() {
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    getImportHistory().then(b => { setBatches(b); setLoading(false); });
  }, []);

  const handleDelete = async (id: string, name: string) => {
    if (!confirm(`آیا می‌خواهید ایمپورت "${name}" و تمام معاملات آن را پاک کنید؟`)) return;
    await deleteImportBatch(id);
    setBatches(prev => prev.filter(b => b.id !== id));
    toast.success('ایمپورت و معاملات مربوطه حذف شدند');
  };

  if (loading) return <div className="text-center py-8 text-muted-foreground text-sm">در حال بارگذاری…</div>;

  if (batches.length === 0) {
    return (
      <div className="text-center py-12 text-muted-foreground">
        <Clock className="w-10 h-10 mx-auto mb-3 opacity-30" />
        <p className="text-sm">هنوز هیچ ایمپورتی انجام نشده</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {batches.map(b => {
        const symbols: string[] = (() => { try { return JSON.parse(b.symbols); } catch { return []; } })();
        const isExp = expanded === b.id;
        return (
          <Card key={b.id} className="border-border/60">
            <CardContent className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="mt-0.5">
                    <FileIcon format={b.format} />
                  </div>
                  <div className="min-w-0">
                    <div className="font-medium text-sm truncate" title={b.fileName}>{b.fileName}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {fmtDatetime(b.importedAt)} · {b.newTrades} معامله وارد شد
                      {b.replaced > 0 && ` · ${b.replaced} جایگزین`}
                      {b.duplicates > 0 && ` · ${b.duplicates} تکراری`}
                    </div>
                    {b.dateRangeStart && (
                      <div className="text-xs text-muted-foreground mt-0.5">
                        بازه: {fmt(b.dateRangeStart)} — {fmt(b.dateRangeEnd)}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge variant="outline" className="text-[10px] uppercase">{b.format}</Badge>
                  <button onClick={() => setExpanded(isExp ? null : b.id)} className="p-1 rounded hover:bg-muted/40 transition-colors">
                    {isExp ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  <button onClick={() => handleDelete(b.id, b.fileName)}
                    className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {isExp && (
                <div className="mt-4 pt-4 border-t border-border/40 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div><span className="text-muted-foreground">کل تشخیص داده‌شده:</span> <span className="font-medium">{b.tradeCount}</span></div>
                  <div><span className="text-muted-foreground">وارد شده:</span> <span className="font-medium text-emerald-500">{b.newTrades}</span></div>
                  <div><span className="text-muted-foreground">تکراری:</span> <span className="font-medium text-amber-500">{b.duplicates}</span></div>
                  <div><span className="text-muted-foreground">رد شده:</span> <span className="font-medium">{b.skipped}</span></div>
                  {b.accountCurrency && <div><span className="text-muted-foreground">ارز:</span> <span className="font-medium">{b.accountCurrency}</span></div>}
                  {b.accountName && <div className="col-span-2"><span className="text-muted-foreground">حساب:</span> <span className="font-medium">{b.accountName}</span></div>}
                  {b.statementTimezone && <div><span className="text-muted-foreground">تایم‌زون:</span> <span className="font-medium">{b.statementTimezone}</span></div>}
                  {symbols.length > 0 && (
                    <div className="col-span-full">
                      <span className="text-muted-foreground">نمادها:</span>{' '}
                      {symbols.map(s => <Badge key={s} variant="outline" className="text-[10px] ml-1">{s}</Badge>)}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Trade preview table
// ─────────────────────────────────────────────────────────────────────────────

function TradePreviewTable({ trades, showAll }: { trades: NormalizedMTTrade[]; showAll: boolean }) {
  const displayed = showAll ? trades : trades.slice(0, 30);

  return (
    <div className="overflow-x-auto rounded-xl border border-border/50 bg-muted/5">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-border/50 bg-muted/20">
            <th className="px-3 py-2 text-right font-medium text-muted-foreground">وضعیت</th>
            <th className="px-3 py-2 text-right font-medium text-muted-foreground">نماد</th>
            <th className="px-3 py-2 text-right font-medium text-muted-foreground">جهت</th>
            <th className="px-3 py-2 text-right font-medium text-muted-foreground">تیکت</th>
            <th className="px-3 py-2 text-right font-medium text-muted-foreground">ورود</th>
            <th className="px-3 py-2 text-right font-medium text-muted-foreground">قیمت ورود</th>
            <th className="px-3 py-2 text-right font-medium text-muted-foreground">قیمت خروج</th>
            <th className="px-3 py-2 text-right font-medium text-muted-foreground">حجم</th>
            <th className="px-3 py-2 text-right font-medium text-muted-foreground">سود/زیان</th>
            <th className="px-3 py-2 text-right font-medium text-muted-foreground">کمیسیون</th>
          </tr>
        </thead>
        <tbody>
          {displayed.map((t, i) => (
            <tr key={i} className={`border-b border-border/30 last:border-0 hover:bg-muted/10 transition-colors ${
              t.errors.length > 0 ? 'bg-destructive/5' : t.isDuplicate ? 'bg-amber-500/5' : ''
            }`}>
              <td className="px-3 py-2"><TradeStatusBadge trade={t} /></td>
              <td className="px-3 py-2 font-medium">{t.symbol}</td>
              <td className="px-3 py-2">
                <span className={t.direction === 'long' ? 'text-emerald-500' : 'text-rose-500'}>
                  {t.direction === 'long' ? '▲ Buy' : '▼ Sell'}
                </span>
              </td>
              <td className="px-3 py-2 text-muted-foreground font-mono">{t.ticket ?? '—'}</td>
              <td className="px-3 py-2 text-muted-foreground">{t.openedAt ? new Date(t.openedAt).toLocaleString('fa-IR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
              <td className="px-3 py-2 tabular-nums">{t.entryPrice?.toFixed(5) ?? '—'}</td>
              <td className="px-3 py-2 tabular-nums">{t.exitPrice?.toFixed(5) ?? '—'}</td>
              <td className="px-3 py-2 tabular-nums">{t.volume ?? '—'}</td>
              <td className={`px-3 py-2 tabular-nums font-medium ${
                (t.profitLoss ?? 0) > 0 ? 'text-emerald-500' : (t.profitLoss ?? 0) < 0 ? 'text-rose-500' : ''
              }`}>
                {t.profitLoss !== null ? (t.profitLoss > 0 ? '+' : '') + t.profitLoss.toFixed(2) : '—'}
              </td>
              <td className="px-3 py-2 tabular-nums text-muted-foreground">
                {t.commission !== null ? t.commission.toFixed(2) : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main component
// ─────────────────────────────────────────────────────────────────────────────

export default function StatementImport() {
  const [, setLocation] = useLocation();
  const [tab, setTab] = useState<'import' | 'history'>('import');
  const [step, setStep] = useState<Step>('upload');
  const [files, setFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [preview, setPreview] = useState<ImportPreviewData | null>(null);
  const [showAllTrades, setShowAllTrades] = useState(false);
  const [duplicateAction, setDuplicateAction] = useState<'skip' | 'replace'>('skip');
  const [skipInvalid, setSkipInvalid] = useState(true);
  const [statementTimezone, setStatementTimezone] = useState('UTC');
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState(0);
  const [result, setResult] = useState<ImportResultData | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── File selection ──────────────────────────────────────────────────────────

  const addFiles = useCallback((newFiles: File[]) => {
    const valid = newFiles.filter(f => getFileFormat(f) !== null);
    const invalid = newFiles.filter(f => getFileFormat(f) === null);
    if (invalid.length > 0) toast.warning(`${invalid.length} فایل پشتیبانی نمی‌شود (فقط HTML، HTM، XLS، XLSX)`);
    setFiles(prev => {
      const existingNames = new Set(prev.map(f => f.name));
      return [...prev, ...valid.filter(f => !existingNames.has(f.name))];
    });
  }, []);

  const onFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    addFiles(Array.from(e.target.files ?? []));
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const onDragOver = (e: React.DragEvent) => { e.preventDefault(); setIsDragging(true); };
  const onDragLeave = () => setIsDragging(false);
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    addFiles(Array.from(e.dataTransfer.files));
  };

  // ── Parse and build preview ─────────────────────────────────────────────────

  const handleBuildPreview = async () => {
    if (files.length === 0) return;
    setParsing(true);
    try {
      const p = await buildImportPreview(files);
      setPreview(p);
      setStep('preview');
    } catch (e) {
      toast.error(`خطا در پارس فایل‌ها: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setParsing(false);
    }
  };

  // ── Execute import ──────────────────────────────────────────────────────────

  const handleImport = async () => {
    if (!preview) return;
    setImporting(true);
    setStep('importing');

    // Simulate progress animation
    const progInterval = setInterval(() => {
      setImportProgress(p => Math.min(p + 8, 90));
    }, 200);

    try {
      const res = await executeMTImport(preview, { duplicateAction, skipInvalid, statementTimezone });
      setResult(res);
      setImportProgress(100);
      clearInterval(progInterval);
      setTimeout(() => setStep('done'), 300);
      if (res.imported > 0 || res.replaced > 0) {
        toast.success(`${res.imported + res.replaced} معامله با موفقیت وارد شد`);
      }
    } catch (e) {
      clearInterval(progInterval);
      toast.error(`خطا در وارد کردن داده‌ها`);
      setStep('options');
    } finally {
      setImporting(false);
    }
  };

  // ── Reset ───────────────────────────────────────────────────────────────────

  const reset = () => {
    setStep('upload'); setFiles([]); setPreview(null); setResult(null);
    setImportProgress(0); setShowAllTrades(false);
  };

  // ─────────────────────────────────────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────────────────────────────────────

  return (
    <div className="max-w-4xl mx-auto pb-16 animate-in fade-in duration-500">
      {/* Header */}
      <div className="flex items-center gap-4 border-b pb-4 mb-6">
        <Button variant="ghost" size="icon" onClick={() => setLocation('/journal/trades')}>
          <ArrowLeft className="w-5 h-5" />
        </Button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold">ایمپورت Statement متاتریدر</h1>
          <p className="text-muted-foreground text-sm mt-0.5">
            وارد کردن تاریخچه معاملات از فایل Statement — کاملاً آفلاین و محلی
          </p>
        </div>
      </div>

      {/* Privacy notice */}
      <Alert className="mb-6 border-emerald-500/30 bg-emerald-500/5">
        <ShieldCheck className="h-4 w-4 text-emerald-500" />
        <AlertDescription className="text-sm text-emerald-600 dark:text-emerald-400">
          تمام پردازش‌ها روی دستگاه شما انجام می‌شود. هیچ اطلاعاتی به اینترنت ارسال نمی‌شود.
          TraderMind هیچ اتصالی به MetaTrader، بروکر یا سرویس خارجی برقرار نمی‌کند.
        </AlertDescription>
      </Alert>

      <Tabs value={tab} onValueChange={(v) => setTab(v as 'import' | 'history')}>
        <TabsList className="mb-6">
          <TabsTrigger value="import">ایمپورت جدید</TabsTrigger>
          <TabsTrigger value="history">تاریخچه ایمپورت</TabsTrigger>
        </TabsList>

        {/* ── Import tab ── */}
        <TabsContent value="import" className="space-y-6">
          <StepBar current={step} />

          {/* ── STEP: Upload ── */}
          {step === 'upload' && (
            <div className="space-y-5">
              {/* Drop zone */}
              <div
                onDragOver={onDragOver}
                onDragLeave={onDragLeave}
                onDrop={onDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`w-full border-2 border-dashed rounded-2xl p-10 flex flex-col items-center gap-4 cursor-pointer transition-all ${
                  isDragging
                    ? 'border-primary bg-primary/5 scale-[1.01]'
                    : 'border-border hover:border-primary/50 hover:bg-muted/10'
                }`}
              >
                <input ref={fileInputRef} type="file" accept={ACCEPTED_TYPES} multiple onChange={onFileInput} className="hidden" />
                <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center">
                  <Upload className="w-8 h-8 text-primary" />
                </div>
                <div className="text-center">
                  <div className="font-semibold text-base">فایل‌های Statement را اینجا رها کنید</div>
                  <div className="text-sm text-muted-foreground mt-1">یا کلیک کنید تا انتخاب شوند</div>
                  <div className="text-xs text-muted-foreground mt-2">
                    پشتیبانی از: <span className="font-medium text-foreground">HTML · HTM · XLS · XLSX</span>
                    <span className="mx-2">·</span>چند فایل همزمان پشتیبانی می‌شود
                  </div>
                </div>
              </div>

              {/* File list */}
              {files.length > 0 && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">{files.length} فایل انتخاب شده</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {files.map((f, i) => {
                      const fmt = getFileFormat(f);
                      return (
                        <div key={i} className="flex items-center gap-3 p-2.5 rounded-lg bg-muted/20 hover:bg-muted/30 transition-colors">
                          <FileIcon format={fmt ?? 'html'} />
                          <div className="flex-1 min-w-0">
                            <div className="text-sm font-medium truncate">{f.name}</div>
                            <div className="text-xs text-muted-foreground">{formatFileSize(f.size)}</div>
                          </div>
                          <Badge variant="outline" className="text-[10px] uppercase shrink-0">{fmt}</Badge>
                          <button onClick={(e) => { e.stopPropagation(); setFiles(prev => prev.filter((_, j) => j !== i)); }}
                            className="p-1.5 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors shrink-0">
                            <XCircle className="w-4 h-4" />
                          </button>
                        </div>
                      );
                    })}
                  </CardContent>
                </Card>
              )}

              {/* MT info */}
              <Card className="bg-muted/10">
                <CardContent className="p-4">
                  <div className="flex items-start gap-3">
                    <Info className="w-4 h-4 text-blue-500 mt-0.5 shrink-0" />
                    <div className="text-sm text-muted-foreground space-y-1">
                      <div className="font-medium text-foreground">نحوه خروجی گرفتن از MetaTrader</div>
                      <div>MT4: <span className="text-foreground">Account History → کلیک راست → Save as Report</span></div>
                      <div>MT5: <span className="text-foreground">History → کلیک راست → Report (HTML یا Excel)</span></div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <div className="flex justify-end">
                <Button onClick={handleBuildPreview} disabled={files.length === 0 || parsing} className="gap-2 min-w-[140px]">
                  {parsing
                    ? <><div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" /> در حال پارس…</>
                    : <>پیش‌نمایش <ArrowRight className="w-4 h-4" /></>
                  }
                </Button>
              </div>
            </div>
          )}

          {/* ── STEP: Preview ── */}
          {step === 'preview' && preview && (
            <div className="space-y-5">
              {/* Per-file parse results */}
              {preview.files.map((f, i) => (
                <div key={i} className={`flex items-center gap-3 p-3 rounded-xl border ${
                  f.parseErrors.length > 0 ? 'border-destructive/30 bg-destructive/5' : 'border-emerald-500/30 bg-emerald-500/5'
                }`}>
                  <FileIcon format={f.format} />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate">{f.fileName}</div>
                    {f.parseErrors.length > 0
                      ? <div className="text-xs text-destructive mt-0.5">{f.parseErrors[0]}</div>
                      : <div className="text-xs text-muted-foreground mt-0.5">
                          {f.trades.length} معامله تشخیص داده شد
                          {f.accountName && ` · حساب: ${f.accountName}`}
                          {f.accountCurrency && ` · ارز: ${f.accountCurrency}`}
                          {f.statementPeriod && ` · ${f.statementPeriod}`}
                        </div>
                    }
                  </div>
                  {f.parseErrors.length > 0
                    ? <XCircle className="w-5 h-5 text-destructive shrink-0" />
                    : <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
                  }
                </div>
              ))}

              {/* Summary stats */}
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base flex items-center gap-2">
                    <BarChart2 className="w-4 h-4 text-primary" />
                    خلاصه تشخیص
                  </CardTitle>
                  {preview.dateRangeStart && (
                    <CardDescription className="flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5" />
                      {fmt(preview.dateRangeStart)} — {fmt(preview.dateRangeEnd)}
                      {preview.accountCurrency && <span className="mr-3">· ارز: {preview.accountCurrency}</span>}
                    </CardDescription>
                  )}
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    <StatCard label="کل تشخیص داده‌شده" value={preview.totalDetected} />
                    <StatCard label="معامله جدید" value={preview.newTrades} color="text-emerald-500" />
                    <StatCard label="تکراری" value={preview.duplicates} color="text-amber-500" />
                    <StatCard label="ناقص" value={preview.incomplete} color="text-blue-500" />
                    <StatCard label="نامعتبر" value={preview.invalid} color="text-rose-500" />
                  </div>

                  {preview.symbols.length > 0 && (
                    <div>
                      <div className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1.5">
                        <TrendingUp className="w-3.5 h-3.5" />
                        نمادهای تشخیص داده‌شده
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {preview.symbols.map(s => (
                          <Badge key={s} variant="outline" className="text-xs">{s}</Badge>
                        ))}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Trade table */}
              {preview.allTrades.length > 0 && (
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-semibold">
                      معاملات {!showAllTrades && preview.allTrades.length > 30 ? `(نمایش ۳۰ از ${preview.allTrades.length})` : `(${preview.allTrades.length})`}
                    </h3>
                    {preview.allTrades.length > 30 && (
                      <button onClick={() => setShowAllTrades(!showAllTrades)}
                        className="text-xs text-primary hover:underline">
                        {showAllTrades ? 'کمتر نمایش بده' : 'همه را نمایش بده'}
                      </button>
                    )}
                  </div>
                  <TradePreviewTable trades={preview.allTrades} showAll={showAllTrades} />
                </div>
              )}

              {/* No trades warning */}
              {preview.totalDetected === 0 && (
                <Alert className="border-amber-500/30 bg-amber-500/5">
                  <AlertTriangle className="h-4 w-4 text-amber-500" />
                  <AlertDescription className="text-amber-600 dark:text-amber-400">
                    هیچ معامله‌ای تشخیص داده نشد. مطمئن شوید فایل Statement معتبر MetaTrader است.
                  </AlertDescription>
                </Alert>
              )}

              <div className="flex justify-between">
                <Button variant="outline" onClick={() => setStep('upload')} className="gap-2">
                  <ArrowLeft className="w-4 h-4" /> بازگشت
                </Button>
                <Button onClick={() => setStep('options')} disabled={preview.totalDetected === 0} className="gap-2">
                  تنظیمات <ArrowRight className="w-4 h-4" />
                </Button>
              </div>
            </div>
          )}

          {/* ── STEP: Options ── */}
          {step === 'options' && preview && (
            <div className="space-y-5">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">مدیریت تکراری‌ها</CardTitle>
                  <CardDescription>{preview.duplicates} معامله تکراری تشخیص داده شد</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {[
                    { v: 'skip', label: 'رد کردن تکراری‌ها', desc: 'معاملاتی که قبلاً ثبت شده‌اند وارد نمی‌شوند' },
                    { v: 'replace', label: 'جایگزین کردن', desc: 'رکورد قدیمی پاک و نسخه جدید ذخیره می‌شود' },
                  ].map(opt => (
                    <button key={opt.v} onClick={() => setDuplicateAction(opt.v as 'skip' | 'replace')}
                      className={`w-full p-3.5 rounded-xl border-2 text-right transition-all ${
                        duplicateAction === opt.v ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/40'
                      }`}>
                      <div className="font-medium text-sm">{opt.label}</div>
                      <div className="text-xs text-muted-foreground mt-0.5">{opt.desc}</div>
                    </button>
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Globe className="w-4 h-4 text-primary" />
                    تایم‌زون Statement
                  </CardTitle>
                  <CardDescription>بروکر شما از چه تایم‌زونی استفاده می‌کند؟</CardDescription>
                </CardHeader>
                <CardContent>
                  <Select value={statementTimezone} onValueChange={setStatementTimezone}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {TIMEZONES.map(tz => (
                        <SelectItem key={tz.value} value={tz.value}>{tz.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">رکوردهای نامعتبر</CardTitle>
                </CardHeader>
                <CardContent>
                  <button onClick={() => setSkipInvalid(!skipInvalid)}
                    className={`w-full p-3.5 rounded-xl border-2 text-right transition-all ${
                      skipInvalid ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/40'
                    }`}>
                    <div className="font-medium text-sm">رد کردن رکوردهای نامعتبر ({preview.invalid} عدد)</div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {skipInvalid
                        ? 'رکوردهایی که اطلاعات ضروری ندارند وارد نمی‌شوند'
                        : 'تلاش برای وارد کردن همه رکوردها — ممکن است با مقادیر پیش‌فرض ذخیره شوند'}
                    </div>
                  </button>
                </CardContent>
              </Card>

              {/* Summary before confirm */}
              <div className="p-4 rounded-xl bg-muted/20 border border-border/50 space-y-2">
                <div className="text-sm font-semibold">خلاصه عملیات</div>
                <div className="text-sm text-muted-foreground space-y-1">
                  <div>✓ <span className="text-foreground font-medium">{preview.newTrades}</span> معامله جدید وارد می‌شود</div>
                  {preview.duplicates > 0 && (
                    <div>{duplicateAction === 'replace' ? '↺' : '✗'}{' '}
                      <span className="text-foreground font-medium">{preview.duplicates}</span> تکراری{' '}
                      {duplicateAction === 'replace' ? 'جایگزین می‌شود' : 'رد می‌شود'}
                    </div>
                  )}
                  {preview.invalid > 0 && skipInvalid && (
                    <div>✗ <span className="text-foreground font-medium">{preview.invalid}</span> نامعتبر رد می‌شود</div>
                  )}
                </div>
              </div>

              <div className="flex justify-between">
                <Button variant="outline" onClick={() => setStep('preview')} className="gap-2">
                  <ArrowLeft className="w-4 h-4" /> بازگشت
                </Button>
                <Button onClick={handleImport} disabled={importing}
                  className="gap-2 bg-emerald-600 hover:bg-emerald-700 text-white min-w-[160px]">
                  <CheckCircle2 className="w-4 h-4" />
                  شروع ایمپورت
                </Button>
              </div>
            </div>
          )}

          {/* ── STEP: Importing ── */}
          {step === 'importing' && (
            <div className="flex flex-col items-center justify-center py-16 gap-6">
              <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center">
                <div className="w-8 h-8 border-3 border-primary border-t-transparent rounded-full animate-spin" style={{ borderWidth: 3 }} />
              </div>
              <div className="text-center">
                <div className="text-lg font-semibold">در حال وارد کردن معاملات…</div>
                <div className="text-sm text-muted-foreground mt-1">لطفاً صبر کنید</div>
              </div>
              <div className="w-full max-w-xs">
                <Progress value={importProgress} className="h-2" />
                <div className="text-xs text-muted-foreground text-center mt-1">{importProgress}%</div>
              </div>
            </div>
          )}

          {/* ── STEP: Done ── */}
          {step === 'done' && result && (
            <div className="space-y-5">
              <div className="flex flex-col items-center py-8 gap-4">
                <div className="w-16 h-16 rounded-full bg-emerald-500/10 flex items-center justify-center">
                  <CheckCircle2 className="w-9 h-9 text-emerald-500" />
                </div>
                <div className="text-center">
                  <div className="text-xl font-bold">ایمپورت کامل شد</div>
                  <div className="text-sm text-muted-foreground mt-1">
                    معاملات وارد شدند و در تمام بخش‌های TraderMind قابل مشاهده‌اند
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <StatCard label="وارد شده" value={result.imported} color="text-emerald-500" />
                <StatCard label="جایگزین شده" value={result.replaced} color="text-blue-500" />
                <StatCard label="رد شده" value={result.skipped} />
                <StatCard label="خطا" value={result.errors.length} color={result.errors.length > 0 ? 'text-rose-500' : ''} />
              </div>

              {result.errors.length > 0 && (
                <Alert className="border-destructive/30 bg-destructive/5">
                  <AlertTriangle className="h-4 w-4 text-destructive" />
                  <AlertDescription>
                    <div className="text-sm font-medium mb-1">خطاها:</div>
                    <ul className="text-xs space-y-0.5">
                      {result.errors.slice(0, 5).map((e, i) => <li key={i} className="text-muted-foreground">• {e}</li>)}
                      {result.errors.length > 5 && <li className="text-muted-foreground">… و {result.errors.length - 5} خطای دیگر</li>}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}

              <div className="p-4 rounded-xl bg-muted/20 border border-border/50">
                <div className="text-sm font-medium mb-3">مراحل بعدی</div>
                <ul className="text-sm text-muted-foreground space-y-2">
                  <li>→ به <strong className="text-foreground">ژورنال معاملات</strong> بروید و هر معامله را با تحلیل و احساسات تکمیل کنید</li>
                  <li>→ اسکرین‌شات‌های ورود و خروج را به هر معامله اضافه کنید</li>
                  <li>→ در <strong className="text-foreground">داشبورد عملکرد</strong> آمار خودکار را ببینید</li>
                </ul>
              </div>

              <div className="flex justify-between flex-wrap gap-3">
                <Button variant="outline" onClick={reset} className="gap-2">
                  <RefreshCcw className="w-4 h-4" /> ایمپورت جدید
                </Button>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => setLocation('/performance')}>
                    داشبورد عملکرد
                  </Button>
                  <Button onClick={() => setLocation('/journal/trades')} className="gap-2">
                    <ArrowLeft className="w-4 h-4" /> رفتن به ژورنال
                  </Button>
                </div>
              </div>
            </div>
          )}
        </TabsContent>

        {/* ── History tab ── */}
        <TabsContent value="history">
          <ImportHistory />
        </TabsContent>
      </Tabs>
    </div>
  );
}
