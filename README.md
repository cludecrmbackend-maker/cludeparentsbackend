# CludeParentsBackend

Ota-ona paneli backend. Ota-ona farzandining CludeCRM dagi **telefon raqami + paroli** bilan kiradi; parol `students.password` dagi bcrypt hash bilan tekshiriladi. Faqat shu o'quvchiga tegishli ma'lumot qaytadi.

## Ishga tushirish

```bash
npm install
npm start
```

## Env (Render/Abasthan)

CludeCustomerBackend dagi qiymatlarning o'zi:

- `SUPABASE_URL`
- `SUPABASE_SECRET_KEY`
- `JWT_SECRET`
- `PORT` (host o'zi beradi)
- `CORS_ORIGINS` (ixtiyoriy, vergul bilan; `*.pages.dev` va `*.vercel.app` avtomatik ruxsat)

## API

- `GET /health`
- `POST /api/parent/login` — `{ phone, password }` → `{ token, children }`
- `GET /api/parent/dashboard` — `Authorization: Bearer <token>`
