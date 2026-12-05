# Cache from Scratch

An in-memory cache built **from zero** in TypeScript with **pure Node.js** — no frameworks, no dependencies. You write the cache itself (TTL expiry, LRU eviction, hit/miss stats), a slow-database product server, and the **Cache-Aside** pattern that connects them — then watch a thundering herd stampede the database, and fix it with **single-flight** request coalescing.

Built live in **RNZONE · Calm Coding — System Design, Episode 2** (silent coding, real measurements).

[![Watch the episode](https://img.shields.io/badge/YouTube-Episode%202-red)](https://www.youtube.com/@rnzone_studio)

---

## فارسی

### این پروژه چیست؟

در قسمت ۲ سری «طراحی سیستم»، یک کش حافظه‌ای را خط‌به‌خط از صفر می‌سازیم:

- **`cache.ts`** — خود کش: بر پایه‌ی `Map` و ترتیب درج آن؛ خواندن هر کلید آن را به انتهای «تازه‌ترین‌ها» می‌برد (لمس LRU)، با **TTL** (انقضای زمانی)، **اخراج LRU** هنگام پر شدن ظرفیت، و آمار کامل hit/miss.
- **`server.ts`** — سرور محصول با دیتابیس شبیه‌سازی‌شده: هر کوئری ۳۰۰ms طول می‌کشد و **شمرده می‌شود**. الگوی **Cache-Aside**: اول کش؛ فقط در miss سراغ دیتابیس می‌رویم و کش را پر می‌کنیم. به‌علاوه‌ی **single-flight**: درخواست‌های هم‌زمانِ یک کلید سرد، منتظر همان یک کوئری می‌مانند.
- **`load-test.ts`** — تست بار روی ۵ محصول داغ: ۶۰ درخواست، حداکثر ۱۲ هم‌زمان، با گزارش میانگین، p95 و تفکیک منبع پاسخ (کش یا دیتابیس).

### پیش‌نیاز

- **Node.js نسخه ۲۲٫۱۸ یا بالاتر** (پیشنهاد: ۲۴) — فایل‌های TypeScript مستقیم و بدون مرحله بیلد اجرا می‌شوند (فقط syntax قابل پاک‌شدن / erasable).

### اجرا

```bash
# سرور با کش (پورت، تأخیر دیتابیس، TTL، ظرفیت)
node server.ts 3001 300 30000 100

# سرور بدون کش، برای مقایسه
node server.ts 3001 300 30000 100 --no-cache

# تست بار
node load-test.ts http://127.0.0.1:3001 60 12

# مجموعه بررسی خودکار (۱۱ بررسی، سناریوهای A تا F)
node verify-all.mjs
```

### سناریوهای ویدئو (همه اندازه‌گیری واقعی‌اند)

> اعداد زیر مال **اجرای اندازه‌گیری قسمت** هستند (دیتابیس ۳۰۰ms، بار: ۶۰ درخواست روی ۵ محصول داغ، حداکثر ۱۲ تا هم‌زمان). روی سخت‌افزار دیگر کمی فرق می‌کنند؛ جهت و نسبت نتیجه‌ها ثابت می‌ماند.

| سناریو | نتیجه |
|---|---|
| بدون کش | میانگین **310ms** — کوئری دیتابیس: **۶۰ از ۶۰** |
| با کش گرم | میانگین **9ms** — کوئری دیتابیس در اجرای بار: **۰** (گرم‌شدن: فقط ۵) |
| TTL ‏(۸۰۰ms) | miss ← hit ← بعد از انقضا دوباره miss |
| LRU ‏(ظرفیت ۳) | قربانی اخراج p2 است (کم‌تازه‌ترین)، نه p1 که تازه خوانده شده |
| استمپید: ۲۰ درخواست هم‌زمان، کلید سرد | بدون single-flight: **۲۰ کوئری** — با single-flight: **۱ کوئری** |

---

## English

### What is this?

Episode 2 of *Calm Coding — System Design* builds an in-memory cache from scratch:

- **`cache.ts`** — the cache: a `Map` whose insertion order *is* the LRU order (a read re-inserts the key at the newest end), TTL expiry, LRU eviction at capacity, full hit/miss/eviction stats.
- **`server.ts`** — a product server over a simulated database (every query costs 300 ms and is **counted**). **Cache-Aside**: check the cache first; on a miss, query the DB and fill the cache. Plus **single-flight** coalescing so a cold-key stampede costs one query, not twenty.
- **`load-test.ts`** — 60 requests over 5 hot products, up to 12 at a time; reports avg / p95 and the cache-vs-database split.

Measured on the episode's machine (Node 24): no cache **avg 310 ms, 60/60 DB queries** → warm cache **avg 9 ms, 0 DB queries** in the load run. Stampede of 20 simultaneous cold requests: **20 queries → 1** with single-flight. `node verify-all.mjs` runs the full 11-check suite (scenarios A–F).

### Run it

```bash
node server.ts 3001 300 30000 100        # cached
node server.ts 3001 300 30000 100 --no-cache
node load-test.ts http://127.0.0.1:3001 60 12
node verify-all.mjs
```

MIT licensed.
