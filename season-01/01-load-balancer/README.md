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

دستورها را از پوشهٔ همین قسمت اجرا کنید. هر بک‌اند در ترمینال خودش فعال می‌ماند؛ لود بالانسر و تست بار هم هرکدام ترمینال جدا دارند:

```bash
# ترمینال ۱ — بک‌اند اول
node server.ts 3001 server-3001

# ترمینال ۲ — بک‌اند دوم
node server.ts 3002 server-3002

# ترمینال ۳ — بک‌اند سوم
node server.ts 3003 server-3003

# ترمینال ۴ — لود بالانسر
node load-balancer.ts 4000 3001,3002,3003 round-robin
# یا به‌جای round-robin: least-connections

# ترمینال ۵ — تست بار، بعد از بالا آمدن سرویس‌ها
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

برای بررسی سریع، نیازی به راه‌اندازی دستی نیست. اگر سرویس‌های بالا در حال اجرا هستند، اول آن‌ها را متوقف کنید تا پورت‌ها آزاد شوند. سپس از پوشهٔ همین قسمت اجرا کنید؛ اسکریپت خودش بک‌اندها و لود بالانسر را راه می‌اندازد:

```bash
node verify-all.mjs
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

Run the commands from this episode's directory. Each backend stays running in its own terminal. The load balancer and load tester also get separate terminals:

```bash
# Terminal 1 — first backend
node server.ts 3001 server-3001

# Terminal 2 — second backend
node server.ts 3002 server-3002

# Terminal 3 — third backend
node server.ts 3003 server-3003

# Terminal 4 — load balancer
node load-balancer.ts 4000 3001,3002,3003 round-robin
# Or use least-connections instead of round-robin.

# Terminal 5 — load test, once the services are running
node load-test.ts http://127.0.0.1:4000/work 60 12
```

### Quick verification

No manual setup is needed. If the services above are running, stop them first to free their ports. From this episode's directory, run the script; it starts the backends and load balancer itself:

```bash
node verify-all.mjs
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
