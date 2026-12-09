'use strict';

// نسخ احتياطي يومي لقاعدة البيانات عبر VACUUM INTO (لقطة متسقة بدون إيقاف السيرفر).
// يحذف فقط الملفات التي تطابق الاسم maintenance-YYYY-MM-DD.db وعمرها أكبر من keepDays.

const fs = require('fs');
const path = require('path');

const BACKUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // كل 6 ساعات (الفحص رخيص، ويتخطى إن وُجدت نسخة اليوم)
const BACKUP_FIRST_DELAY_MS = 60 * 1000; // بعد دقيقة من الإقلاع
const BACKUP_NAME_RE = /^maintenance-(\d{4})-(\d{2})-(\d{2})\.db$/;

const pad2 = (n) => String(n).padStart(2, '0');

// اسم النسخة لتاريخ محلي (وليس UTC) حتى يطابق يوم الصيانة الفعلي
function backupFileName(date) {
  return `maintenance-${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}.db`;
}

// ينشئ نسخة اليوم إن لم تكن موجودة، ثم يحذف النسخ الأقدم من keepDays يوماً
function runBackup(db, dir, keepDays, now = new Date()) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, backupFileName(now));
  if (fs.existsSync(file)) return { skipped: true, file, deleted: [] };

  // نكتب في ملف مؤقت ثم نعيد التسمية، حتى لا تُعدّ نسخة ناقصة كأنها نسخة اليوم
  const tmp = file + '.tmp';
  fs.rmSync(tmp, { force: true });
  db.exec("VACUUM INTO '" + tmp.replace(/'/g, "''") + "'");
  fs.renameSync(tmp, file);

  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - keepDays);
  const deleted = [];
  for (const name of fs.readdirSync(dir)) {
    const m = BACKUP_NAME_RE.exec(name);
    if (!m) continue;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (d < cutoff) {
      fs.unlinkSync(path.join(dir, name));
      deleted.push(name);
    }
  }
  return { skipped: false, file, deleted };
}

// مهمة داخل السيرفر: نسخة بعد دقيقة من الإقلاع ثم كل 6 ساعات. الأخطاء تُسجَّل ولا توقف السيرفر.
function startBackups(db, opts = {}) {
  const { dir, keepDays } = opts;
  const initialDelayMs = opts.initialDelayMs === undefined ? BACKUP_FIRST_DELAY_MS : opts.initialDelayMs;
  const run = () => {
    try {
      const r = runBackup(db, dir, keepDays);
      if (!r.skipped) console.log('[BACKUP] تم حفظ نسخة احتياطية: ' + r.file);
      return r;
    } catch (err) {
      console.error('[BACKUP] فشل النسخ الاحتياطي:', err.message);
      return null;
    }
  };
  const first = setTimeout(run, initialDelayMs);
  const timer = setInterval(run, BACKUP_INTERVAL_MS);
  if (typeof first.unref === 'function') first.unref();
  if (typeof timer.unref === 'function') timer.unref();
  return { run, stop: () => { clearTimeout(first); clearInterval(timer); } };
}

module.exports = {
  BACKUP_INTERVAL_MS,
  backupFileName,
  runBackup,
  startBackups,
};
