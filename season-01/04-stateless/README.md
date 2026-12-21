# Stateless Servers from Scratch

Stateless servers built **from zero** in TypeScript with **pure Node.js** — no frameworks, no dependencies. A shop server (login + cart) runs behind a load balancer, and the session is kept three ways: **sticky session**, a **shared session store**, and an **HMAC-signed token** — after the in-memory session breaks first.

Built live in **RNZONE · Calm Coding — System Design, Episode 4** (silent coding, real measurements).

▶️ Video: [How Stateless Servers Work (Sticky vs Shared Store vs Signed Token)](https://youtu.be/NVAoU8P31uw)

---

## فارسی

### این پروژه چیست؟

در قسمت ۴ سری «طراحی سیستم»، سرور stateless را خط‌به‌خط از صفر می‌سازیم. مشتری چند ایتم به سبد خریدش اضافه می‌کند، ولی موقع پرداخت سبدش خالی است — چون سبد فقط روی سرور اول بود و سرور دوم اصلاً نمی‌شناختش.

- **`server.ts`** — سرور فروشگاه (login + سبد) با سه حالت نگهداری session: `memory` (داخل حافظه‌ی همان پروسس)، `shared` (در انبار مشترک) و `token` (برگه دست خود مشتری، امضاشده با HMAC).
- **`load-balancer.ts`** — پخش‌کننده‌ی درخواست‌ها: `rr` یکی‌درمیون، یا `sticky` همیشه همون سرور.
- **`session-store.ts`** — انبار مشترک sessionها؛ این‌جا یک KV کوچیک روی `node:http` است، تو production معمولاً Redis.
- **`token.ts`** — token امضاشده از صفر: `base64url(payload) + "." + base64url(HMAC)` با مقایسه‌ی `timingSafeEqual`.
- **`harness.mjs`** — راه‌انداز سناریوها: سرورها و load balancer را بالا می‌آورد و درخواست‌های سبد را می‌فرستد.
- **`verify-all.mjs`** — مجموعه بررسی خودکار (۲۲ بررسی).

### پیش‌نیاز

- **Node.js نسخه ۲۲٫۱۸ یا بالاتر** (پیشنهاد: ۲۴) — فایل‌های TypeScript مستقیم و بدون مرحله بیلد اجرا می‌شوند.

### اجرا

```bash
# ساده‌ترین راه: همه‌ی سناریوها خودکار
node verify-all.mjs

# دستی — حالت memory (همون حالت خراب قسمت):
node server.ts 4101 server-1 memory
node server.ts 4102 server-2 memory
node load-balancer.ts 4100 rr http://localhost:4101,http://localhost:4102
# بعد: POST http://localhost:4100/login و بعد POST /cart/add

# حالت shared — اول انبار مشترک:
node session-store.ts 4300
node server.ts 4101 server-1 shared http://localhost:4300
node server.ts 4102 server-2 shared http://localhost:4300

# حالت token — secret از محیط می‌آید، روی هر دو سرور یکی است:
TOKEN_SECRET=change-me node server.ts 4101 server-1 token
TOKEN_SECRET=change-me node server.ts 4102 server-2 token
```

### سناریوهای ویدئو (همه اندازه‌گیری واقعی‌اند)

> اعداد زیر مال **اجرای اندازه‌گیری قسمت** هستند (localhost، ۲۰ درخواست سبد بعد از login، ۳ اجرا، میانه؛ شمارش هر ۳ اجرا یکی بود). روی سخت‌افزار دیگر کمی فرق می‌کنند؛ جهت و نسبت نتیجه‌ها ثابت می‌ماند.

| سناریو | نتیجه |
|---|---|
| session توی حافظه + round-robin | **۱۰ جواب، ۱۰ تا 401** — هر جواب از سرور اول، هر 401 از سرور دوم |
| sticky session (همیشه همون سرور) | **۲۰ از ۲۰** درست شد؛ سرور پین‌شده بخوابه **۵ تا 502** |
| انبار مشترک (session store) | **۲۰ از ۲۰**؛ سرور بخوابه **۱۰ از ۱۰**، انبار بخوابه **۵ تا 503** |
| token امضاشده (برگه دست خودت) | **۲۰ از ۲۰**؛ دست‌کاری **401**، منقضی **401**، بعد از logout هنوز جواب می‌دهد (بیرون انداختن ندارد)؛ اندازه‌ی token با سبد ۲۰تایی **352 bytes** |

نکته‌ی صادقانه: ادعای قسمت درستی زیر اسکیل افقی است، نه سرعت — throughput، Redis واقعی و چند ماشین تست نشده‌اند. `node verify-all.mjs` هر ۲۲ بررسی را اجرا می‌کند.

---

## English

### What is this?

Episode 4 of *Calm Coding — System Design* builds stateless servers from scratch. A customer adds items to the cart, but at checkout the cart is empty — the cart lived only on the first server, and the second server never knew them.

- **`server.ts`** — shop server (login + cart) with three session modes: `memory` (in-process Map), `shared` (shared session store), `token` (HMAC-signed token carried by the client).
- **`load-balancer.ts`** — round-robin (`rr`) or sticky (`sticky`) request distribution.
- **`session-store.ts`** — the shared session store; a tiny KV server here, usually Redis in production.
- **`token.ts`** — signed token from scratch: `base64url(payload) + "." + base64url(HMAC)`, verified with `timingSafeEqual`.
- **`harness.mjs`** — scenario runner used by the verification suite.
- **`verify-all.mjs`** — the full 22-check verification suite.

Measured on the episode's machine (localhost, 20 cart requests after login, median of 3 runs, counts identical every run): in-memory session + round-robin **10 ok / 10×401**; sticky **20/20**, pinned-server death **5×502**; shared store **20/20**, server death **10/10**, store death **5×503**; signed token **20/20**, tamper **401**, expiry **401**, logout ineffective until expiry, token size with a 20-item cart **352 bytes**. The claim is correctness under horizontal scaling, not speed — throughput, real Redis and multi-machine setups were not tested.

### Run it

```bash
node verify-all.mjs   # all scenarios, 22 checks

# or manually, e.g. the broken in-memory mode:
node server.ts 4101 server-1 memory
node server.ts 4102 server-2 memory
node load-balancer.ts 4100 rr http://localhost:4101,http://localhost:4102
```

MIT licensed.
