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
  const [teacher, center, allGroups, payments, attendances, notifications, debts] = await Promise.all([
    one('teachers', pick(student, 'teacherid', 'teacherId')),
    one('admincustomers', adminId),
    rows('groups'),
    rows('payments', q => q.eq('studentid', sid)),
    rows('attendances', q => q.eq('studentid', sid)),
    rows('notifications', q => q.eq('studentid', sid)).catch(() => []),
    rows('debts').catch(() => [])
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
      records: att.slice(0, 120).map(a => ({ id: idOf(a), date: String(a.date || '').slice(0, 10), status: a.status || '', reason: a.reason || '' }))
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
    notifications: notifications.filter(n => String(adminOf(n) || adminId) === String(adminId))
      .sort((a, b) => new Date(pick(b, 'createdat', 'createdAt') || 0) - new Date(pick(a, 'createdat', 'createdAt') || 0))
      .slice(0, 30).map(n => ({ id: idOf(n), title: n.title || '', message: n.message || '', date: pick(n, 'createdat', 'createdAt') || null, isRead: Boolean(pick(n, 'isread', 'isRead')) }))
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
    const candidates = (await rows('students')).filter(s => normalizePhone(s.phone) === phone);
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
