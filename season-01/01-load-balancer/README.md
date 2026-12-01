# Load Balancer from Scratch

A load balancer built **from zero** in TypeScript with **pure Node.js** — no frameworks, no dependencies. You write the backend server, a load tester, and the load balancer itself: Round Robin, Least Connections, health checks, live failover with retry, and an honest `503` when nothing is left.

Built live in **RNZONE · Calm Coding — System Design, Episode 1** (silent coding, real measurements).

[![Watch the episode](https://img.shields.io/badge/YouTube-Episode%201-red)](https://www.youtube.com/@rnzone_studio)

---

## فارسی

### این پروژه چیست؟

در این قسمت از سری «طراحی سیستم»، یک لود بالانسر را خط‌به‌خط از صفر می‌سازیم:

- **`server.ts`** — یک سرور بک‌اند با ظرفیت شبیه‌سازی‌شده: هر سرور هم‌زمان فقط ۲ درخواست را پردازش می‌کند (هر کدام ۱۰۰ms) و بقیه در صف می‌مانند. همین صف است که یک سرور تنها را زیر بار «ذوب» می‌کند.
- **`load-test.ts`** — ابزار تست بار دست‌ساز خودمان: ۶۰ درخواست با ۱۲ هم‌روندی، با گزارش میانگین، p95 و سهم هر سرور.
- **`load-balancer.ts`** — خود لود بالانسر: پروکسی HTTP با دو الگوریتم **Round Robin** و **Least Connections**، چک سلامتی هر ثانیه، **تلاش دوباره (Retry)** روی سرور سالم وقتی یک سرور وسط کار می‌میرد، و پاسخ **503** وقتی هیچ سرور سالمی نمانده است.

### پیش‌نیاز

- **Node.js نسخه ۲۲٫۱۸ یا بالاتر** (پیشنهاد: ۲۴) — فایل‌های TypeScript مستقیم و بدون مرحله بیلد اجرا می‌شوند.

### اجرا

سه ترمینال باز کنید:

```bash
# ترمینال ۱ — سه سرور بک‌اند
node server.ts 3001 server-3001
node server.ts 3002 server-3002
node server.ts 3003 server-3003

# ترمینال ۲ — لود بالانسر
node load-balancer.ts 4000 3001,3002,3003 round-robin
# یا: least-connections

# ترمینال ۳ — تست بار
node load-test.ts http://127.0.0.1:4000/work 60 12
```

### سناریوهای ویدئو (همه اندازه‌گیری واقعی‌اند)

> اعداد زیر مال **اجرای ضبط‌شدهٔ قسمت** هستند (بار: ۶۰ درخواست، حداکثر ۱۲ تا هم‌زمان). روی سخت‌افزار دیگر کمی فرق می‌کنند؛ جهت و نسبت نتیجه‌ها ثابت می‌ماند. یک بازبینی مستقل هم هر ۱۰ بررسی `verify-all` را روی Node 24 پاس کرد.

| سناریو | نتیجه |
|---|---|
| یک سرور تنها زیر بار | میانگین ≈ **۵۵۹ms** — صف منفجر می‌شود |
| سه سرور + Round Robin | میانگین ≈ **۱۹۴ms**، تقسیم دقیق **20/20/20** |
| کشتن یک سرور وسط تست | **۰ خطا** — چک سلامتی + Retry |
| سرورهای نابرابر (۱۰۰/۱۰۰/۳۰۰ms) | Least Connections در p95 برنده است (≈۶۰۲ در برابر ≈۱۵۰۴ms) |
| هیچ سرور سالمی نیست | `HTTP 503 {"error":"no healthy backends"}` |

### تست خودکار

کل رفتار بالا با یک دستور بررسی می‌شود:

```bash
node verify-all.mjs
# 10 checks — scenarios A–E — expect: 10 passed, 0 failed
```

### قدم بعدی

قسمت بعد: **Cache از صفر** — وقتی کاربر لاگین‌کرده بین سرورها جابه‌جا می‌شود، سشن‌اش گم می‌شود؛ state را می‌بریم بیرون از سرور.

---

## English

### What is this?

Episode 1 of a from-scratch System Design series. One backend with a simulated capacity of **2 concurrent requests** (100ms of work each) melts under load — a single server answers 60 requests (up to 12 at a time) at a **559ms average** in the recorded run. So we build the fix ourselves:

- **`server.ts`** — the backend (capacity queue, `/work`, `/health`, `/stats`)
- **`load-test.ts`** — a tiny home-grown load tester (total / concurrency, avg, p95, per-server split)
- **`load-balancer.ts`** — an HTTP proxy load balancer with **Round Robin** and **Least Connections**, 1s health checks, **retry on the next healthy backend** when one dies mid-flight, and an honest **503** when no healthy backend remains

### Run it

Requires **Node.js ≥ 22.18** (24 recommended) — the TypeScript runs natively, zero build step, zero dependencies.

```bash
node server.ts 3001 server-3001        # ×3 on ports 3001–3003
node load-balancer.ts 4000 3001,3002,3003 round-robin
node load-test.ts http://127.0.0.1:4000/work 60 12
node verify-all.mjs                     # automated check of every scenario
```

### Measured results (from the episode)

| Scenario | Result |
|---|---|
| Single server | ≈ **559ms** average |
| 3 servers + Round Robin | ≈ **194ms** average, split exactly **20/20/20** |
| Server killed mid-run | **0 errors** (health check + retry) |
| Uneven backends, Least Connections vs Round Robin | p95 ≈ **602ms** vs ≈ **1504ms** |
| No healthy backends | `503 {"error":"no healthy backends"}` |

---

## License

MIT © Reza Nangir (RNZONE) — use it, learn from it, ship your own version.
