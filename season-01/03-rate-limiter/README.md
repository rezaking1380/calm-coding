# Rate Limiter from Scratch

A rate limiter built **from zero** in TypeScript with **pure Node.js** — no frameworks, no dependencies. Three algorithms behind one interface (**Token Bucket**, **Fixed Window**, **Sliding Window**), per-client quotas, and honest `429` responses with `Retry-After` plus the draft `RateLimit` / `RateLimit-Policy` headers — then a 60-request burst proves what each algorithm really does.

Built live in **RNZONE · Calm Coding — System Design, Episode 3** (silent coding, real measurements).

[![Watch the episode](https://img.shields.io/badge/YouTube-Episode%203-red)](https://youtu.be/JY4ves2OA4c)

---

## فارسی

### این پروژه چیست؟

در قسمت ۳ سری «طراحی سیستم»، یک Rate Limiter را خط‌به‌خط از صفر می‌سازیم:

- **`rate-limiter.ts`** — هر سه algorithm پشت یک interface: **Token Bucket** (ظرفیت + refill پیوسته)، **Fixed Window** (شمارنده‌ی هر پنجره) و **Sliding Window** (لاگ زمان requestها). سهمیه برای هر client جداست و کلیدهای بی‌استفاده با sweep پاک می‌شوند.
- **`server.ts`** — سرور محصول با middleware محدودکننده: request مجاز محصول را می‌گیرد، request ردشده قبل از هر کاری **429** با `Retry-After` می‌گیرد. کلید client از هدر `x-client-id` می‌آید (جایگزین هویت احرازشده در دمو؛ در production نباید به هدر خام client اعتماد کرد).
- **`burst-test.ts`** — تست burst: همه‌ی requestها هم‌زمان از یک client، با گزارش تفکیک 200 و 429 و مقدار `Retry-After`.

### پیش‌نیاز

- **Node.js نسخه ۲۲٫۱۸ یا بالاتر** (پیشنهاد: ۲۴) — فایل‌های TypeScript مستقیم و بدون مرحله بیلد اجرا می‌شوند.

### اجرا

```bash
# سرور با Token Bucket (پورت، algorithm، limit، پنجره به ثانیه)
node server.ts 3002 token-bucket 20 60

# همان limit با دو algorithm دیگر
node server.ts 3002 fixed-window 20 60
node server.ts 3002 sliding-window 20 60

# بدون limiter، برای مقایسه
node server.ts 3002 token-bucket 20 60 --no-limit

# تست burst: ۶۰ request هم‌زمان از یک client
node burst-test.ts http://127.0.0.1:3002 60

# مجموعه بررسی خودکار (۱۸ بررسی، سناریوهای A تا G)
node verify-all.mjs
```

### سناریوهای ویدئو (همه اندازه‌گیری واقعی‌اند)

> اعداد زیر مال **اجرای اندازه‌گیری قسمت** هستند (localhost، burst شصت‌تایی از یک client، limit بیست request در ۶۰ ثانیه، ۳ اجرا، میانه). روی سخت‌افزار دیگر کمی فرق می‌کنند؛ جهت و نسبت نتیجه‌ها ثابت می‌ماند.

| سناریو | نتیجه |
|---|---|
| بدون limiter | هر **۶۰** request رد شد، **۰** تا 429 |
| Token Bucket | **۲۰** رد شد، **۴۰** تا 429 — `Retry-After` فقط **۳ ثانیه** |
| Fixed Window | **۲۰** رد شد، **۴۰** تا 429 — `Retry-After` حدود **۵۲ ثانیه** |
| Sliding Window | **۲۰** رد شد، **۴۰** تا 429 — `Retry-After` **۶۰ ثانیه** |
| نقص مرزی Fixed Window | با limit پنج request در ۱۰ ثانیه، **۱۰ request در ۱ ثانیه** رد شد (پایان یک پنجره + شروع بعدی)؛ Sliding Window همان خط زمانی را بست: ۵ رد، ۵ تا 429 |

نکته‌ی صادقانه: شمارنده‌ها در حافظه‌اند (Redis ساخته نشد) و هدرهای `RateLimit` هنوز draft هستند، نه RFC.

---

## English

### What is this?

Episode 3 of *Calm Coding — System Design* builds a rate limiter from scratch:

- **`rate-limiter.ts`** — three algorithms behind one interface: **Token Bucket** (capacity + continuous refill), **Fixed Window** (per-window counter), **Sliding Window** (request-timestamp log). Quotas are per client; stale keys are swept.
- **`server.ts`** — a product server behind limiter middleware: allowed requests get the product, denied ones get **429** + `Retry-After` before any work happens. The client key comes from the `x-client-id` header (a stand-in for authenticated identity in the demo — never trust a raw client header in production).
- **`burst-test.ts`** — fires the whole burst at once from one client and reports the 200/429 split and `Retry-After`.

Measured on the episode's machine (localhost, 60 simultaneous requests from one client, limit 20 per 60 s, median of 3 runs): no limiter **60 passed / 0×429**; each algorithm **20 passed / 40×429**, but `Retry-After` differs — Token Bucket **3 s**, Fixed Window **~52 s**, Sliding Window **60 s**. The Fixed Window boundary flaw let **10 requests through in 1 second** against a 5-per-10 s limit; Sliding Window closed it. Counters are in memory (no Redis), and the `RateLimit` headers are still a draft, not an RFC. `node verify-all.mjs` runs the full 18-check suite (scenarios A–G).

### Run it

```bash
node server.ts 3002 token-bucket 20 60     # or fixed-window / sliding-window
node server.ts 3002 token-bucket 20 60 --no-limit
node burst-test.ts http://127.0.0.1:3002 60
node verify-all.mjs
```

MIT licensed.
