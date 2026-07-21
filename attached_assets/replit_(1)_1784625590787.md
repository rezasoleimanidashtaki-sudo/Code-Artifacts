# TraderMind

یه اپ کامل برای معامله‌گران: ساخت استراتژی، تحلیل، ثبت معاملات، و ژورنال روزانه — همه داده‌ها به صورت local در مرورگر (IndexedDB) ذخیره می‌شن.

## Run & Operate

- `pnpm --filter @workspace/tradermind run dev` — اجرای اپ اصلی TraderMind
- `pnpm --filter @workspace/api-server run dev` — اجرای API server (پورت 5000)
- `pnpm run typecheck` — typecheck کامل روی همه پکیج‌ها
- `pnpm run build` — typecheck + build همه پکیج‌ها
- `pnpm --filter @workspace/api-spec run codegen` — بازسازی API hooks و Zod schemas از OpenAPI spec
- `pnpm --filter @workspace/db run push` — push تغییرات DB schema (فقط dev)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- Frontend: React 19 + Vite + Tailwind CSS v4
- DB محلی: Dexie (IndexedDB) — بدون نیاز به backend
- State: Zustand
- Routing: Wouter
- UI: shadcn/ui + Radix UI
- Drag & Drop: @dnd-kit
- Charts: Recharts
- API: Express 5 (فعلاً فقط health check)
- Validation: Zod, drizzle-zod

## Where things live

- `artifacts/tradermind/src/db/database.ts` — تعریف همه جداول Dexie (source of truth برای data model)
- `artifacts/tradermind/src/pages/` — همه صفحات اپ
- `artifacts/tradermind/src/services/` — منطق دسترسی به داده‌ها
- `artifacts/tradermind/src/components/` — کامپوننت‌های مشترک (Layout, Sidebar, ...)
- `artifacts/tradermind/src/security/` — سرویس امنیت (PIN/password lock)
- `artifacts/tradermind/src/store/` — Zustand stores
- `lib/api-spec/openapi.yaml` — OpenAPI spec (source of truth برای API contracts)

## Architecture decisions

- همه داده‌ها offline-first در IndexedDB (Dexie) ذخیره می‌شن — نیاز به backend ندارن
- PWA با قابلیت نصب (vite-plugin-pwa)
- پشتیبانی از export/import داده (JSZip)
- قفل امنیتی با PIN (Security service)
- Lazy loading صفحات برای بارگذاری سریع‌تر

## Product

- داشبورد و آمار معاملات
- استراتژی‌ساز با drag & drop
- ثبت معاملات (Journal)
- تحلیل چند تایم‌فریمی
- پروفایل معامله‌گر
- بانک دانش (Knowledge Base)
- گزارش‌های Edge Analytics
- Live Trade tracker
- پشتیبان‌گیری و بازیابی

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
