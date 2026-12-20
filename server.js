require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 5002;
const JWT_SECRET = process.env.JWT_SECRET;
const supabase = (process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY)
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } })
  : null;

app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
const ALLOWED_ORIGIN = 'https://cludecrmparents.pages.dev';
app.use(cors({
  origin(origin, cb) {
    if (!origin || origin === ALLOWED_ORIGIN) return cb(null, true);
    return cb(new Error('CORS ruxsat bermadi'));
  }
}));
app.use(express.json({ limit: '100kb' }));

const pick = (o, ...n) => { for (const k of n) if (o && o[k] !== undefined && o[k] !== null) return o[k]; };
const idOf = r => String(pick(r, 'id', '_id') || '');
const adminOf = r => pick(r, 'admincustomerid', 'adminCustomerId', 'admin_id', 'admincustomer_id');
const money = v => Math.max(0, Math.round(Number(String(v ?? 0).replace(/[^\d.-]/g, '')) || 0));
const configured = () => Boolean(supabase && JWT_SECRET);
// Telefonni solishtirish uchun normallashtirish: faqat raqamlar, oxirgi 9 tasi
// (+998 90 123 45 67, 998901234567 va 901234567 bir xil hisoblanadi).
const normalizePhone = v => String(v || '').replace(/\D/g, '').slice(-9);
// "Bugun" Toshkent vaqti bilan hisoblanadi: server UTC da ishlaydi, shuning
// uchun UTC sanasi bilan hisoblasak, Toshkentda 00:00–05:00 oralig'ida
// to'lov eslatmasi bir kunga xato chiqadi ("bugun" o'rniga "1 kundan keyin").
// Noto'g'ri sana (bo'sh/buzilgan) uchun null qaytadi — chaqiruvchi tekshirishi shart,
// aks holda NaN JSON da null bo'lib, frontendda "null kundan keyin" chiqadi.
const tashkentDay = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
function dayString(d) {
  const s = String(d || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(s + 'T00:00:00Z');
    return (!isNaN(t) && new Date(t).toISOString().slice(0, 10) === s) ? s : null;
  }
  const x = new Date(s);
  return isNaN(x) ? null : tashkentDay(x);
}
function daysUntil(d, now) {
  const s = dayString(d);
  if (!s) return null;
  return Math.round((Date.parse(s + 'T00:00:00Z') - Date.parse(tashkentDay(now || new Date()) + 'T00:00:00Z')) / 86400000);
}
// Oxirgi n kun ichidagi (kelajakdagi emas) sana uchun true.
const withinDays = (d, n) => { const x = daysUntil(d); return x !== null && x >= -n && x <= 0; };

function requireConfig(req, res, next) {
  if (!configured()) return res.status(503).json({ success: false, message: 'Server sozlanmagan: SUPABASE_URL, SUPABASE_SECRET_KEY va JWT_SECRET kerak.' });
  next();
}
async function rows(table, build) {
  let q = supabase.from(table).select('*');
  if (build) q = build(q);
  const { data, error } = await q.limit(1000);
  if (error) throw error;
  return data || [];
}
// Filtrsiz o'qishda 1000 qator chegarasi qolib ketmasin: sahifalab hammasini olamiz.
// (Aks holda jami 1000 dan ko'p o'quvchi bo'lsa, keyingilari panelga kira olmaydi.)
async function rowsAll(table) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(table).select('*').range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}
async function one(table, id) {
  if (!id) return null;
  const { data, error } = await supabase.from(table).select('*').eq('id', String(id)).maybeSingle();
  if (error) throw error;
  return data;
}
function auth(req, res, next) {
  const token = String(req.header('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ success: false, message: 'Token topilmadi.' });
  try {
    const d = jwt.verify(token, JWT_SECRET);
    if (d.role !== 'parent_panel' || !Array.isArray(d.studentIds) || !d.studentIds.length) throw new Error('role');
    req.parent = d; next();
  } catch { return res.status(401).json({ success: false, message: 'Sessiya tugagan. Qayta kiring.' }); }
}

async function childDashboard(student) {
  const sid = idOf(student), adminId = adminOf(student);
  const [teacher, center, allGroups, payments, attendances, debts] = await Promise.all([
    one('teachers', pick(student, 'teacherid', 'teacherId')),
    one('admincustomers', adminId),
    rowsAll('groups'),
    rows('payments', q => q.eq('studentid', sid)),
    rows('attendances', q => q.eq('studentid', sid)),
    rows('debts', q => q.eq('entityid', sid)).catch(() => [])
  ]);
  const groupIds = (pick(student, 'groupids', 'groupIds') || []).map(String);
  const groups = allGroups.filter(g => String(adminOf(g)) === String(adminId) &&
    (groupIds.includes(idOf(g)) || (Array.isArray(g.students) && g.students.map(String).includes(sid))));
  const teacherOk = teacher && String(adminOf(teacher)) === String(adminId) ? teacher : null;
  const myPayments = payments.filter(p => String(adminOf(p) || adminId) === String(adminId))
    .sort((a, b) => new Date(pick(b, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0) - new Date(pick(a, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0));
  const myDebts = debts.filter(d => String(pick(d, 'entityid', 'entityId') || '') === sid &&
    ['unpaid', 'partial'].includes(String(d.status || '').toLowerCase()) &&
    String(adminOf(d) || adminId) === String(adminId));
  const debtAmount = myDebts.reduce((s, d) => s + Math.max(0, money(d.amount) - money(pick(d, 'paidamount', 'paidAmount'))), 0);
  const att = attendances.filter(a => String(adminOf(a) || adminId) === String(adminId))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const present = att.filter(a => ['keldi', 'present', 'kechikdi', 'late'].includes(String(a.status || '').toLowerCase())).length;
  // Bildirishnomalar: `notifications` jadvali markaz admini uchun (undagi
  // xabarlarni ota-onaga ko'rsatish mumkin emas), shuning uchun ota-onaga
  // tegishli xabarlar shu farzandning o'z ma'lumotidan yasaladi.
  const fmtMoney = n => Number(n || 0).toLocaleString('uz-UZ') + " so'm";
  const parentNotifs = [];
  if (debtAmount > 0) parentNotifs.push({ id: 'debt', type: 'debt', severity: 'bad', title: 'Qarz', message: fmtMoney(debtAmount) + ' qarz bor.', date: null, isRead: false });
  const nextPay = pick(student, 'nextpaymentdate', 'nextPaymentDate');
  let paymentReminder = null;
  const nextPayDays = nextPay ? daysUntil(nextPay) : null;
  if (nextPayDays !== null) {
    const days = nextPayDays;
    const monthly = money(pick(student, 'paymentamount', 'paymentAmount', 'monthlypayment', 'monthlyPayment'));
    paymentReminder = { date: dayString(nextPay), daysLeft: days, amount: monthly,
      state: days < 0 ? 'overdue' : days === 0 ? 'today' : days <= 7 ? 'soon' : 'upcoming' };
    if (days <= 7) parentNotifs.push({ id: 'next-payment', type: 'payment', severity: days < 0 ? 'bad' : 'warn',
      title: "Keyingi to'lov eslatmasi",
      message: (days < 0 ? "To'lov sanasi " + Math.abs(days) + " kun oldin o'tib ketgan." : days === 0 ? "To'lov bugun." : days + " kundan keyin to'lov.") +
        (monthly ? ' Summa: ' + fmtMoney(monthly) + '.' : ''),
      date: nextPay, isRead: false });
  }
  const lastPaid = myPayments.find(p => String(p.status || 'paid').toLowerCase() === 'paid');
  if (lastPaid) {
    const paidDate = pick(lastPaid, 'paidat', 'paidAt', 'createdat', 'createdAt');
    if (paidDate && withinDays(paidDate, 30)) parentNotifs.push({ id: 'paid-' + idOf(lastPaid), type: 'payment', severity: 'ok',
      title: "To'lov qabul qilindi", message: fmtMoney(lastPaid.amount) + " to'lov qabul qilindi.", date: paidDate, isRead: false });
  }
  // Kelmaslik ham faqat yaqin 30 kun ichida ko'rsatiladi (kechikish 14, to'lov 30 kun kabi):
  // aks holda yillar oldingi bitta kelmaslik qizil bildirishnoma bo'lib abadiy turadi.
  const lastAbsent = att.find(a => ['kelmadi', 'absent'].includes(String(a.status || '').toLowerCase()) && withinDays(a.date, 30));
  if (lastAbsent) parentNotifs.push({ id: 'absent-' + idOf(lastAbsent), type: 'attendance', severity: 'bad', title: 'Davomat', message: String(lastAbsent.date || '').slice(0, 10) + ' kuni darsga kelmadi.' + (lastAbsent.reason ? ' Sabab: ' + lastAbsent.reason : ''), date: lastAbsent.date || null, isRead: false });
  const lastLate = att.find(a => ['kechikdi', 'late'].includes(String(a.status || '').toLowerCase()) && withinDays(a.date, 14));
  if (lastLate) parentNotifs.push({ id: 'late-' + idOf(lastLate), type: 'attendance', severity: 'warn', title: 'Davomat', message: String(lastLate.date || '').slice(0, 10) + ' kuni darsga kechikib keldi.', date: lastLate.date || null, isRead: false });
  return {
    student: {
      id: sid, fullName: pick(student, 'fullname', 'fullName') || '', email: student.email || '',
      phone: student.phone || '', avatar: student.avatar || null, status: student.status || 'active',
      group: student.group || '', birthDate: pick(student, 'birthdate', 'birthDate') || null,
      monthlyPayment: money(pick(student, 'paymentamount', 'paymentAmount', 'monthlypayment', 'monthlyPayment')),
      nextPaymentDate: pick(student, 'nextpaymentdate', 'nextPaymentDate') || null
    },
    center: center ? { name: pick(center, 'schoolname', 'brandname', 'fullname', 'fullName') || 'CludeCRM', logo: pick(center, 'logo', 'avatar') || null } : null,
    teacher: teacherOk ? { id: idOf(teacherOk), fullName: pick(teacherOk, 'fullname', 'fullName') || '', subject: teacherOk.subject || '', phone: teacherOk.phone || '' } : null,
    groups: groups.map(g => ({ id: idOf(g), name: g.name || '', subject: g.subject || '', schedule: Array.isArray(g.schedule) ? g.schedule : [], status: g.status || 'active' })),
    attendance: {
      total: att.length, present, percent: att.length ? Math.round(present * 100 / att.length) : 0,
      records: att.slice(0, 366).map(a => {
        const g = allGroups.find(x => idOf(x) === String(pick(a, 'groupid', 'groupId') || ''));
        return { id: idOf(a), date: String(a.date || '').slice(0, 10), status: a.status || '', reason: a.reason || '', group: g ? (g.name || '') : '' };
      })
    },
    payments: {
      debtAmount, debtCount: myDebts.length,
      totalPaid: myPayments.filter(p => String(p.status || 'paid').toLowerCase() === 'paid').reduce((s, p) => s + money(p.amount), 0),
      records: myPayments.slice(0, 60).map(p => ({
        id: idOf(p), amount: money(p.amount), status: p.status || 'paid',
        method: pick(p, 'paymentmethod', 'paymentMethod') || '', type: pick(p, 'paymenttype', 'paymentType') || '',
        date: pick(p, 'paidat', 'paidAt', 'createdat', 'createdAt') || null, note: p.note || ''
      }))
    },
    paymentReminder,
    notifications: parentNotifs
  };
}

app.get('/', (req, res) => res.json({ success: true, service: 'CludeParentsBackend', configured: configured() }));
app.get('/health', (req, res) => res.json({ success: true, configured: configured(), time: new Date().toISOString() }));

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Juda ko‘p urinish. 15 daqiqadan keyin qayta urining.' } });

app.post('/api/parent/login', requireConfig, loginLimiter, async (req, res) => {
  try {
    const phone = normalizePhone(req.body?.phone);
    const password = String(req.body?.password || '');
    if (phone.length < 9 || !password) return res.status(400).json({ success: false, message: 'Telefon raqam va parol majburiy.' });
    const candidates = (await rowsAll('students')).filter(s => normalizePhone(s.phone) === phone);
    const matched = [];
    for (const s of candidates) {
      if (!s.password) continue;
      let ok = false;
      try { ok = await bcrypt.compare(password, String(s.password)); } catch { ok = false; }
      if (ok) matched.push(s);
    }
    if (!matched.length) return res.status(401).json({ success: false, message: 'Telefon raqam yoki parol noto‘g‘ri.' });
    const token = jwt.sign({ role: 'parent_panel', studentIds: matched.map(idOf), phone }, JWT_SECRET, { expiresIn: '7d' });
    const children = await Promise.all(matched.map(childDashboard));
    res.json({ success: true, message: 'Muvaffaqiyatli kirdingiz.', token, children });
  } catch (e) {
    console.error('Parent login:', e.message);
    res.status(500).json({ success: false, message: 'Server xatosi. Keyinroq qayta urining.' });
  }
});

app.get('/api/parent/dashboard', requireConfig, auth, async (req, res) => {
  try {
    const students = (await Promise.all(req.parent.studentIds.map(id => one('students', id)))).filter(Boolean);
    if (!students.length) return res.status(401).json({ success: false, message: 'O‘quvchi topilmadi.' });
    res.json({ success: true, children: await Promise.all(students.map(childDashboard)) });
  } catch (e) {
    console.error('Parent dashboard:', e.message);
    res.status(500).json({ success: false, message: 'Ma’lumot yuklanmadi.' });
  }
});

app.use((req, res) => res.status(404).json({ success: false, message: 'Topilmadi.' }));
if (require.main === module) app.listen(PORT, () => console.log(`CludeParentsBackend ${PORT} portda`));
module.exports = app;
module.exports.normalizePhone = normalizePhone;
module.exports.daysUntil = daysUntil;
