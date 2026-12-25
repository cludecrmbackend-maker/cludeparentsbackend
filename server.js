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
    return cb(null, false); // begona origin: 500 HTML emas, shunchaki CORS yo'q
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
    const studentIds = Array.isArray(d.studentIds) ? d.studentIds : [];
    const teacherIds = Array.isArray(d.teacherIds) ? d.teacherIds : [];
    const staffIds = Array.isArray(d.staffIds) ? d.staffIds : [];
    // Faqat CRM Ota-ona panelida yaratilgan ota-ona sessiyasi qabul qilinadi.
    if (d.role !== 'parent_panel' || !d.parentId) throw new Error('role');
    req.parent = { ...d, studentIds, teacherIds, staffIds }; next();
  } catch { return res.status(401).json({ success: false, message: 'Sessiya tugagan. Qayta kiring.' }); }
}
// Jadval kuni turli yozuvda kelishi mumkin (Dushanba / Monday / SHAN /
// Shanba kuni / Понедельник / 1) — hammasini o'zbekcha nomga keltiramiz.
// Markaz (CludeCRM akkaunti) obunasi tugagan bo'lsa panel yopiladi:
// login ham, eski sessiya ham kirmaydi. Ma'lumotlar O'CHIRILMAYDI —
// obuna yangilangach hammasi joyida davom etadi. Faqat CludeCRM
// akkauntining o'zi o'chirilsa ma'lumotlar ham o'chadi (Admin Main).
function subscriptionBlock(center, now) {
  if (!center) return { code: 'account_deleted', message: "Markaz akkaunti o'chirilgan. Panelga kirib bo'lmaydi." };
  if (center.role === 'admin_main') return null;
  let sub = center.subscription || {};
  if (typeof sub === 'string') { try { sub = JSON.parse(sub) || {}; } catch { sub = {}; } }
  const endRaw = sub.endDate || sub.enddate || null;
  const end = endRaw ? new Date(endRaw) : null;
  const expired = !!(end && !isNaN(end) && end < (now || new Date()));
  const noSub = !sub.type || sub.type === 'none';
  if (!expired && !noSub) return null;
  return {
    code: expired ? 'subscription_expired' : 'no_subscription',
    endDate: expired ? endRaw : null,
    message: (expired ? "Markaz obunasi tugagan. " : "Markaz obunasi yo'q. ") +
      "To'lov qilinmaguncha panelga kira olmaysiz. Ma'lumotlaringiz o'chmagan — " +
      "obuna yangilangach qayta kira olasiz. Markaz rahbariyatiga murojaat qiling."
  };
}
async function subscriptionGuardFor(adminId, res) {
  const center = await one('admincustomers', adminId);
  const block = subscriptionBlock(center);
  if (!block) return true;
  res.status(403).json({ success: false, action: 'logout', ...block });
  return false;
}
async function subscriptionGuard(req, res, next) {
  try {
    if (await subscriptionGuardFor(req.parent.parentAdminId, res)) next();
  } catch (e) { console.error('Obuna tekshiruvi:', e.message); res.status(500).json({ success: false, message: 'Server xatosi. Keyinroq qayta urining.' }); }
}

const DAY_NAMES = ['Dushanba', 'Seshanba', 'Chorshanba', 'Payshanba', 'Juma', 'Shanba', 'Yakshanba'];
function normalizeDay(v) {
  const s = String(v ?? '').trim().toLowerCase().replace(/\.$/, '').replace(/\s+kuni$/, '');
  const map = {
    dushanba: 0, monday: 0, mon: 0, 'понедельник': 0, 'пн': 0, du: 0, 1: 0,
    seshanba: 1, tuesday: 1, tue: 1, 'вторник': 1, 'вт': 1, se: 1, 2: 1,
    chorshanba: 2, wednesday: 2, wed: 2, 'среда': 2, 'ср': 2, ch: 2, 3: 2,
    payshanba: 3, thursday: 3, thu: 3, 'четверг': 3, 'чт': 3, pa: 3, 4: 3,
    juma: 4, friday: 4, fri: 4, 'пятница': 4, 'пт': 4, ju: 4, 5: 4,
    shanba: 5, saturday: 5, sat: 5, shan: 5, 'суббота': 5, 'сб': 5, sh: 5, 6: 5,
    yakshanba: 6, sunday: 6, sun: 6, 'воскресенье': 6, 'вс': 6, ya: 6, 0: 6, 7: 6
  };
  return s in map ? DAY_NAMES[map[s]] : (String(v || '').trim() || '');
}
function normSchedule(list) {
  return (Array.isArray(list) ? list : []).filter(s => s && typeof s === 'object').map(s => ({
    day: normalizeDay(s.day || s.weekday),
    startTime: String(s.startTime || s.starttime || s.start || s.from || ''),
    endTime: String(s.endTime || s.endtime || s.end || s.to || ''),
    subject: String(s.subject || s.subjectName || ''),
    group: String(s.group || s.groupName || ''),
    room: String(s.room || '')
  })).filter(s => s.day || s.startTime);
}

// Bir dars o'qituvchi jadvalida ham, guruh jadvalida ham bo'lsa ikki marta chiqmasin.
function dedupeLessons(list) {
  const seen = new Set();
  return (list || []).filter(l => {
    const k = [l.day, l.startTime, l.endTime, l.group || l.subject || ''].join('|');
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
}

// Imtihonlar markaz qatoridagi telegramsettings.exams JSON ro'yxatida
// saqlanadi (o'qituvchi paneli yozadi). Ota-onaga faqat o'z farzandining
// bahosi chiqadi — boshqa o'quvchilar bahosi javobga umuman kirmaydi.
function studentExams(center, studentId, groups) {
  let s = pick(center, 'telegramsettings', 'telegramSettings') || {};
  if (typeof s === 'string') { try { s = JSON.parse(s) || {}; } catch { s = {}; } }
  const list = (s && typeof s === 'object' && Array.isArray(s.exams)) ? s.exams : [];
  const sid = String(studentId);
  return list
    .filter(e => e && typeof e === 'object' && e.id && e.scores &&
      Object.prototype.hasOwnProperty.call(e.scores, sid))
    .map(e => {
      const score = Number(e.scores[sid]);
      const maxScore = Number(e.maxScore) || 0;
      const g = (groups || []).find(x => idOf(x) === String(e.groupId || ''));
      return {
        id: String(e.id), name: e.name || '', date: String(e.date || '').slice(0, 10),
        groupId: String(e.groupId || ''), groupName: g ? (g.name || '') : '',
        subject: g ? (g.subject || '') : '',
        score: Number.isFinite(score) ? score : null, maxScore,
        percent: Number.isFinite(score) && maxScore > 0 ? Math.round(score * 1000 / maxScore) / 10 : null
      };
    })
    .filter(e => e.score !== null)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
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
  const exams = studentExams(center, sid, allGroups);
  const lastExam = exams.find(e => withinDays(e.date, 30));
  if (lastExam) parentNotifs.push({ id: 'exam-' + lastExam.id, type: 'exam',
    severity: lastExam.percent !== null && lastExam.percent >= 60 ? 'ok' : 'warn', title: 'Imtihon natijasi',
    message: (lastExam.name || 'Imtihon') + ': ' + lastExam.score + '/' + lastExam.maxScore + ' ball' +
      (lastExam.percent !== null ? ' (' + lastExam.percent + '%)' : '') + '.',
    date: lastExam.date || null, isRead: false });
  return {
    student: {
      id: sid, fullName: pick(student, 'fullname', 'fullName') || '', email: student.email || '',
      phone: student.phone || '', avatar: student.avatar || null, status: student.status || 'active',
      group: student.group || '', birthDate: pick(student, 'birthdate', 'birthDate') || null,
      monthlyPayment: money(pick(student, 'paymentamount', 'paymentAmount', 'monthlypayment', 'monthlyPayment')),
      nextPaymentDate: pick(student, 'nextpaymentdate', 'nextPaymentDate') || null
    },
    center: center ? { name: pick(center, 'schoolname', 'brandname', 'fullname', 'fullName') || 'CludeCRM', logo: pick(center, 'logo', 'avatar') || null } : null,
    teacher: teacherOk ? { id: idOf(teacherOk), fullName: pick(teacherOk, 'fullname', 'fullName') || '', subject: teacherOk.subject || '', phone: teacherOk.phone || '', avatar: teacherOk.avatar || null } : null,
    groups: groups.map(g => ({ id: idOf(g), name: g.name || '', subject: g.subject || '', avatar: g.avatar || null, schedule: normSchedule(g.schedule).sort((a, b) => DAY_NAMES.indexOf(a.day) - DAY_NAMES.indexOf(b.day) || String(a.startTime).localeCompare(String(b.startTime))), status: g.status || 'active' })),
    attendance: {
      total: att.length, present, percent: att.length ? Math.round(present * 100 / att.length) : 0,
      records: att.slice(0, 366).map(a => {
        const g = allGroups.find(x => idOf(x) === String(pick(a, 'groupid', 'groupId') || '') && String(adminOf(x)) === String(adminId));
        return { id: idOf(a), date: String(a.date || '').slice(0, 10), status: a.status || '', reason: a.reason || '', group: g ? (g.name || '') : '' };
      })
    },
    payments: {
      debtAmount, debtCount: myDebts.length,
      totalPaid: myPayments.filter(p => String(p.status || 'paid').toLowerCase() === 'paid').reduce((s, p) => s + money(p.amount), 0),
      records: myPayments.slice(0, 500).map(p => ({
        id: idOf(p), amount: money(p.amount), status: p.status || 'paid',
        method: pick(p, 'paymentmethod', 'paymentMethod') || '', month: p.month || '', type: pick(p, 'paymenttype', 'paymentType') || '',
        date: pick(p, 'paidat', 'paidAt', 'createdat', 'createdAt') || null, note: p.note || ''
      }))
    },
    exams,
    paymentReminder,
    notifications: parentNotifs
  };
}

// O'qituvchi ham xuddi o'quvchidek telefon + parol bilan kiradi va
// o'z guruhlari, o'quvchilari, dars jadvali va davomatini ko'radi.
async function teacherDashboard(teacher) {
  const tid = idOf(teacher), adminId = adminOf(teacher);
  const [center, allGroups, allStudents, attendances, payments] = await Promise.all([
    one('admincustomers', adminId),
    rowsAll('groups'),
    rowsAll('students'),
    rows('attendances', q => q.eq('teacherid', tid)),
    rows('payments', q => q.eq('teacherid', tid)).catch(() => [])
  ]);
  const sameAdmin = r => String(adminOf(r) || adminId) === String(adminId);
  const groups = allGroups.filter(g => String(pick(g, 'teacherid', 'teacherId') || '') === tid && sameAdmin(g));
  const groupIds = groups.map(idOf);
  const groupName = id => { const g = groups.find(x => idOf(x) === String(id)); return g ? (g.name || '') : ''; };
  // O'quvchilar: guruh ro'yxatidan ham, o'quvchining teacherid sidan ham.
  const myStudents = allStudents.filter(s => sameAdmin(s) &&
    (String(pick(s, 'teacherid', 'teacherId') || '') === tid ||
     groups.some(g => Array.isArray(g.students) && g.students.map(String).includes(idOf(s)))));
  const studentGroups = s => groups
    .filter(g => (Array.isArray(g.students) && g.students.map(String).includes(idOf(s))) ||
      (pick(s, 'groupids', 'groupIds') || []).map(String).includes(idOf(g)))
    .map(g => g.name || '').filter(Boolean);
  const todayStr = tashkentDay(new Date());
  const todayDay = DAY_NAMES[(new Date(todayStr + 'T00:00:00Z').getUTCDay() + 6) % 7];
  // O'qituvchining o'z davomati: studentid/staffid bo'sh yozuvlar.
  // (O'quvchi davomatida ham teacherid turadi — ularni aralashtirmaymiz.)
  const att = attendances.filter(a => sameAdmin(a) && !pick(a, 'studentid', 'studentId') && !pick(a, 'staffid', 'staffId'))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const present = att.filter(a => ['keldi', 'present', 'kechikdi', 'late'].includes(String(a.status || '').toLowerCase())).length;
  // Bugungi o'quvchi davomati guruhlar bo'yicha (guruh kartasida ko'rsatish uchun).
  const todayStudentAtt = attendances.filter(a => sameAdmin(a) && pick(a, 'studentid', 'studentId') &&
    String(a.date || '').slice(0, 10) === todayStr && groupIds.includes(String(pick(a, 'groupid', 'groupId') || '')));
  const salaryPayments = payments.filter(p => sameAdmin(p) &&
    pick(p, 'paymenttype', 'paymentType') === 'teacher_salary')
    .sort((a, b) => new Date(pick(b, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0) - new Date(pick(a, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0));
  const lessons = normSchedule(teacher.lessons);
  const todayLessons = dedupeLessons([
    ...lessons.filter(l => l.day === todayDay).map(l => ({ ...l, source: 'lesson' })),
    ...groups.flatMap(g => normSchedule(g.schedule).filter(s => s.day === todayDay)
      .map(s => ({ ...s, group: s.group || g.name || '', subject: s.subject || g.subject || '', source: 'group' })))
  ]).sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
  return {
    teacher: {
      id: tid, fullName: pick(teacher, 'fullname', 'fullName') || '', email: teacher.email || '',
      phone: teacher.phone || '', avatar: teacher.avatar || null, status: teacher.status || 'active',
      subject: teacher.subject || '',
      salary: money(pick(teacher, 'paymentamount', 'paymentAmount') ?? teacher.salary),
      nextPaymentDate: pick(teacher, 'nextpaymentdate', 'nextPaymentDate') || null
    },
    center: center ? { name: pick(center, 'schoolname', 'brandname', 'fullname', 'fullName') || 'CludeCRM', logo: pick(center, 'logo', 'avatar') || null } : null,
    groups: groups.map(g => {
      const gAtt = todayStudentAtt.filter(a => String(pick(a, 'groupid', 'groupId') || '') === idOf(g));
      const count = st => gAtt.filter(a => st.includes(String(a.status || '').toLowerCase())).length;
      return {
        id: idOf(g), name: g.name || '', subject: g.subject || '', avatar: g.avatar || null, status: g.status || 'active',
        schedule: normSchedule(g.schedule),
        studentCount: myStudents.filter(s =>
          (Array.isArray(g.students) && g.students.map(String).includes(idOf(s))) ||
          (pick(s, 'groupids', 'groupIds') || []).map(String).includes(idOf(g))).length,
        todayAttendance: gAtt.length ? {
          present: count(['keldi', 'present']), late: count(['kechikdi', 'late']),
          absent: count(['kelmadi', 'absent']), excused: count(['sababli', 'excused']), total: gAtt.length
        } : null
      };
    }),
    students: myStudents
      .sort((a, b) => String(pick(a, 'fullname', 'fullName') || '').localeCompare(String(pick(b, 'fullname', 'fullName') || '')))
      .map(s => ({
        id: idOf(s), fullName: pick(s, 'fullname', 'fullName') || '', phone: s.phone || '',
        avatar: s.avatar || null, status: s.status || 'active', groups: studentGroups(s)
      })),
    lessons,
    today: { date: todayStr, day: todayDay, lessons: todayLessons },
    attendance: {
      total: att.length, present, percent: att.length ? Math.round(present * 100 / att.length) : 0,
      records: att.slice(0, 366).map(a => ({
        id: idOf(a), date: String(a.date || '').slice(0, 10), status: a.status || '',
        reason: a.reason || '', group: groupName(pick(a, 'groupid', 'groupId'))
      }))
    },
    salaryPayments: {
      totalPaid: salaryPayments.filter(p => String(p.status || 'paid').toLowerCase() === 'paid').reduce((s, p) => s + money(p.amount), 0),
      records: salaryPayments.slice(0, 500).map(p => ({
        id: idOf(p), amount: money(p.amount), status: p.status || 'paid',
        method: pick(p, 'paymentmethod', 'paymentMethod') || '', month: p.month || '',
        date: pick(p, 'paidat', 'paidAt', 'createdat', 'createdAt') || null, note: p.note || ''
      }))
    }
  };
}

// Xodim ham xuddi o'qituvchidek telefon + parol bilan kiradi va
// ish jadvali, davomati va maosh to'lovlarini ko'radi.
// Parol CRM'da xodim qo'shish/tahrirlashda qo'yiladi (bcrypt hash
// `password` ustunida yoki telegram JSON ichidagi panelPasswordHash da).
async function staffDashboard(staff) {
  const sid = idOf(staff), adminId = adminOf(staff);
  const [center, attendances, salaryRows] = await Promise.all([
    one('admincustomers', adminId),
    rows('attendances', q => q.eq('staffid', sid)),
    rows('staffpayments', q => q.eq('staffid', sid)).catch(() => [])
  ]);
  const sameAdmin = r => String(adminOf(r) || adminId) === String(adminId);
  const todayStr = tashkentDay(new Date());
  const todayDay = DAY_NAMES[(new Date(todayStr + 'T00:00:00Z').getUTCDay() + 6) % 7];
  const att = attendances.filter(sameAdmin)
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const present = att.filter(a => ['keldi', 'present', 'kechikdi', 'late'].includes(String(a.status || '').toLowerCase())).length;
  const schedule = normSchedule(pick(staff, 'workdays', 'workDays'))
    .sort((a, b) => DAY_NAMES.indexOf(a.day) - DAY_NAMES.indexOf(b.day) ||
      String(a.startTime).localeCompare(String(b.startTime)));
  const salaryPayments = salaryRows.filter(sameAdmin)
    .sort((a, b) => new Date(pick(b, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0) - new Date(pick(a, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0));
  return {
    staff: {
      id: sid, fullName: pick(staff, 'fullname', 'fullName') || '', email: staff.email || '',
      phone: staff.phone || '', avatar: staff.avatar || null, status: staff.status || 'active',
      position: staff.position || '',
      salary: money(pick(staff, 'paymentamount', 'paymentAmount') ?? staff.salary),
      nextPaymentDate: pick(staff, 'nextpaymentdate', 'nextPaymentDate') || null
    },
    center: center ? { name: pick(center, 'schoolname', 'brandname', 'fullname', 'fullName') || 'CludeCRM', logo: pick(center, 'logo', 'avatar') || null } : null,
    schedule,
    today: { date: todayStr, day: todayDay, work: schedule.filter(s => s.day === todayDay) },
    attendance: {
      total: att.length, present, percent: att.length ? Math.round(present * 100 / att.length) : 0,
      records: att.slice(0, 366).map(a => ({
        id: idOf(a), date: String(a.date || '').slice(0, 10), status: a.status || '',
        reason: a.reason || '', group: ''
      }))
    },
    salaryPayments: {
      totalPaid: salaryPayments.filter(p => String(p.status || 'paid').toLowerCase() === 'paid').reduce((s, p) => s + money(p.amount), 0),
      records: salaryPayments.slice(0, 500).map(p => ({
        id: idOf(p), amount: money(p.amount), status: p.status || 'paid',
        method: pick(p, 'paymentmethod', 'paymentMethod') || '', month: p.month || '',
        date: pick(p, 'paidat', 'paidAt', 'createdat', 'createdAt') || null,
        note: String(p.note || '').replace(/\s*\[__SCHEDULED__:[^\]]+\]\s*/g, ' ').trim()
      }))
    }
  };
}

app.get('/', (req, res) => res.json({ success: true, service: 'CludeParentsBackend', configured: configured() }));
app.get('/health', (req, res) => res.json({ success: true, configured: configured(), time: new Date().toISOString() }));

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true,
  message: { success: false, message: 'Juda ko‘p urinish. 15 daqiqadan keyin qayta urining.' } });

// CRM "Ota-ona" panelida yaratilgan ota-onalar markazning
// admincustomers.telegramsettings JSONidagi `parents` ro'yxatida turadi.
// Ota-ona o'z telefon + paroli bilan kirib, biriktirilgan
// student/teacher/staff dashboardlarini ko'radi.
function parentsOfCenter(center) {
  let s = pick(center, 'telegramsettings', 'telegramSettings') || {};
  if (typeof s === 'string') { try { s = JSON.parse(s) || {}; } catch { s = {}; } }
  if (!s || typeof s !== 'object' || Array.isArray(s)) return [];
  return (Array.isArray(s.parents) ? s.parents : [])
    .filter(p => p && typeof p === 'object' && p.id)
    .map(p => ({ ...p, _adminId: idOf(center) }));
}
async function allParents() {
  const centers = await rowsAll('admincustomers');
  return centers.flatMap(parentsOfCenter);
}
async function findParentLogin(phone, password) {
  const candidates = (await allParents()).filter(p => normalizePhone(p.phone) === phone && p.passwordHash);
  for (const p of candidates) {
    let ok = false;
    try { ok = await bcrypt.compare(password, String(p.passwordHash)); } catch { ok = false; }
    if (ok) return p;
  }
  return null;
}
async function findParentById(parentId, adminId) {
  if (!parentId) return null;
  const centers = adminId ? [await one('admincustomers', adminId)].filter(Boolean) : await rowsAll('admincustomers');
  for (const c of centers) {
    const found = parentsOfCenter(c).find(p => String(p.id) === String(parentId));
    if (found) return found;
  }
  return null;
}
// Biriktirilgan insonlar faqat ota-ona markazidan olinadi.
async function linkedPeople(parent) {
  const links = Array.isArray(parent.links) ? parent.links : [];
  const ids = type => [...new Set(links.filter(l => l && l.type === type && l.id).map(l => String(l.id)))];
  const load = async (table, list) => {
    const found = await Promise.all(list.map(id => one(table, id)));
    return found.filter(r => r && String(adminOf(r)) === String(parent._adminId));
  };
  const [students, teachers, staff] = await Promise.all([
    load('students', ids('student')),
    load('teachers', ids('teacher')),
    load('staff', ids('staff'))
  ]);
  return { students, teachers, staff };
}
async function dashboardsFor(students, teachers, staffRows) {
  const [children, teacherDash, staffDash] = await Promise.all([
    Promise.all(students.map(childDashboard)),
    Promise.all(teachers.map(teacherDashboard)),
    Promise.all(staffRows.map(staffDashboard))
  ]);
  return { children, teachers: teacherDash, staff: staffDash };
}

app.post('/api/parent/login', requireConfig, loginLimiter, async (req, res) => {
  try {
    const phone = normalizePhone(req.body?.phone);
    const password = String(req.body?.password || '');
    if (phone.length < 9) return res.status(400).json({ success: false, message: 'Telefon raqam to‘liq kiritilmagan.' });
    if (!password) return res.status(400).json({ success: false, message: 'Parol majburiy.' });
    // CRM "Ota-ona" panelida yaratilgan ota-ona: telefon + parol,
    // biriktirilgan insonlarning dashboardlari qaytadi.
    const parent = await findParentLogin(phone, password);
    if (parent) {
      if (!(await subscriptionGuardFor(parent._adminId, res))) return;
      const linked = await linkedPeople(parent);
      const token = jwt.sign({
        role: 'parent_panel',
        parentId: String(parent.id),
        parentAdminId: String(parent._adminId),
        parentName: parent.fullName || '',
        studentIds: linked.students.map(idOf),
        teacherIds: linked.teachers.map(idOf),
        staffIds: linked.staff.map(idOf),
        phone,
        pv: Number(parent.tokenVersion || 0)
      }, JWT_SECRET); // muddatsiz: ota-ona har kirishda taniladi
      const dash = await dashboardsFor(linked.students, linked.teachers, linked.staff);
      return res.json({
        success: true, message: 'Muvaffaqiyatli kirdingiz.', token,
        parent: { id: String(parent.id), fullName: parent.fullName || '', phone: parent.phone || '', photo: parent.photo || null },
        ...dash
      });
    }
    // O'quvchi/o'qituvchi/xodim o'z telefoni bilan kira olmaydi:
    // faqat CRM Ota-ona panelida yaratilgan ota-ona kiradi.
    return res.status(401).json({ success: false, message: 'Telefon raqam yoki parol noto‘g‘ri.' });
  } catch (e) {
    console.error('Parent login:', e.message);
    res.status(500).json({ success: false, message: 'Server xatosi. Keyinroq qayta urining.' });
  }
});

app.get('/api/parent/dashboard', requireConfig, auth, subscriptionGuard, async (req, res) => {
  try {
    // Ota-ona tokeni bo'lsa biriktirishlar har safar yangidan o'qiladi:
    // CRMda biriktirish o'zgarsa/o'chirilsa, panelda ham darhol bilinadi.
    {
      const parent = await findParentById(req.parent.parentId, req.parent.parentAdminId);
      if (!parent) return res.status(401).json({ success: false, message: 'Foydalanuvchi topilmadi.' });
      // Telefon/parol CRMda yangilangan bo'lsa eski sessiya bekor.
      if (Number(req.parent.pv || 0) !== Number(parent.tokenVersion || 0)) {
        return res.status(401).json({ success: false, message: 'Sessiya tugagan. Qayta kiring.' });
      }
      const linked = await linkedPeople(parent);
      const dash = await dashboardsFor(linked.students, linked.teachers, linked.staff);
      return res.json({
        success: true,
        parent: { id: String(parent.id), fullName: parent.fullName || '', phone: parent.phone || '', photo: parent.photo || null },
        ...dash
      });
    }
  } catch (e) {
    console.error('Parent dashboard:', e.message);
    res.status(500).json({ success: false, message: 'Ma’lumot yuklanmadi.' });
  }
});

app.use((req, res) => res.status(404).json({ success: false, message: 'Topilmadi.' }));
// Buzilgan JSON ham HTML emas, JSON xato qaytarsin.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err && err.type === 'entity.parse.failed' ? 400 : (err && err.status) || 500;
  res.status(status).json({ success: false, message: status === 400 ? 'So‘rov noto‘g‘ri.' : 'Server xatosi. Keyinroq qayta urining.' });
});
if (require.main === module) app.listen(PORT, () => console.log(`CludeParentsBackend ${PORT} portda`));
module.exports = app;
module.exports.normalizePhone = normalizePhone;
module.exports.daysUntil = daysUntil;
module.exports.normalizeDay = normalizeDay;
module.exports.normSchedule = normSchedule;
module.exports.parentsOfCenter = parentsOfCenter;
module.exports.subscriptionBlock = subscriptionBlock;
module.exports.studentExams = studentExams;
module.exports.dedupeLessons = dedupeLessons;
