'use strict';

// تحويل هادئ لبلاغات «بانتظار التأكيد» إلى «مكتمل» بعد 4 ساعات من الإغلاق.
// لا يُنشئ هذا الملف أي إشعار (notifications / Web Push / واتساب) ولا أي صف في
// ticket_actions — التحويل مجرد تحديث حالة في قاعدة البيانات.

const AUTO_CONFIRM_HOURS = 4;
const AUTO_CONFIRM_INTERVAL_MS = 60 * 1000; // دقيقة واحدة

function cutoffExpression(hours) {
  const h = Number(hours);
  if (!Number.isFinite(h) || h < 0) throw new Error('عدد الساعات غير صالح');
  return `datetime('now', '-${h} hours')`;
}

// يُرجع عدد البلاغات التي تم تحويلها. الشرط status='pending_confirmation'
// يضمن أن التحويل يحدث مرة واحدة فقط حتى لو زارت المهمة نفس البلاغ مجدداً.
function autoConfirmStaleTickets(db, hours = AUTO_CONFIRM_HOURS) {
  const info = db.prepare(`
    UPDATE tickets
       SET status = 'confirmed', confirmed_at = datetime('now')
     WHERE status = 'pending_confirmation'
       AND closed_at IS NOT NULL
       AND closed_at <= ${cutoffExpression(hours)}
  `).run();
  return Number(info.changes) || 0;
}

// مهمة مجدولة داخل السيرفر: فحص فوري عند التشغيل (لتعويض أي توقف للسيرفر)
// ثم كل دقيقة. لا تمنع عملية Node من إغلاق نفسها عند عدم وجود سيرفر.
function startAutoConfirmScheduler(db, opts = {}) {
  const hours = opts.hours === undefined ? AUTO_CONFIRM_HOURS : opts.hours;
  const intervalMs = opts.intervalMs === undefined ? AUTO_CONFIRM_INTERVAL_MS : opts.intervalMs;
  const run = () => {
    try { return autoConfirmStaleTickets(db, hours); }
    catch (err) { console.error('فحص التأكيد التلقائي فشل:', err.message); return 0; }
  };
  run();
  const timer = setInterval(run, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return { run, timer, stop: () => clearInterval(timer) };
}

module.exports = {
  AUTO_CONFIRM_HOURS,
  AUTO_CONFIRM_INTERVAL_MS,
  autoConfirmStaleTickets,
  startAutoConfirmScheduler,
};
