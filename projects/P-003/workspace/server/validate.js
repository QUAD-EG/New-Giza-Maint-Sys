import { validation } from './errors.js';
import { isValidDate, isValidMonth } from './time.js';
import { ayahsIn, absIndex } from './quran.js';

export function normalizeMobile(input) {
  if (typeof input !== 'string') return null;
  let s = input.replace(/[\s\-().]/g, '');
  // Arabic-Indic digits to ASCII
  s = s.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660));
  if (s.startsWith('+20')) s = s.slice(3);
  else if (s.startsWith('0020')) s = s.slice(4);
  else if (s.startsWith('20') && s.length === 12) s = s.slice(2);
  if (/^1[0125]\d{8}$/.test(s)) s = `0${s}`;
  return /^01[0125]\d{8}$/.test(s) ? s : null;
}

export function mobile(v, field = 'mobile') {
  const m = normalizeMobile(v);
  if (!m) throw validation('رقم الموبايل غير صحيح', field);
  return m;
}

export function object(body, allowed, required = []) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw validation('البيانات المرسلة غير صحيحة');
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) throw validation('حقل غير معروف', k);
  }
  for (const k of required) {
    if (body[k] === undefined) throw validation('حقل مطلوب', k);
  }
  return body;
}

export function str(v, field, min, max) {
  if (typeof v !== 'string') throw validation('قيمة نصية مطلوبة', field);
  const t = v.trim();
  if (t.length < min || t.length > max) throw validation(`الطول المسموح من ${min} إلى ${max} حرف`, field);
  return t;
}

export function int(v, field, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isInteger(v) || v < min || v > max) throw validation('رقم صحيح غير مقبول', field);
  return v;
}

export function bool(v, field) {
  if (typeof v !== 'boolean') throw validation('قيمة منطقية مطلوبة', field);
  return v;
}

export function oneOf(v, list, field) {
  if (typeof v !== 'string' || !list.includes(v)) throw validation('قيمة غير مسموحة', field);
  return v;
}

export function dateStr(v, field = 'date') {
  if (!isValidDate(v)) throw validation('التاريخ لازم يكون بصيغة YYYY-MM-DD', field);
  return v;
}

export function monthStr(v, field = 'month') {
  if (!isValidMonth(v)) throw validation('الشهر لازم يكون بصيغة YYYY-MM', field);
  return v;
}

export function password(v, field = 'password') {
  if (typeof v !== 'string' || v.length < 10 || v.length > 200) {
    throw validation('كلمة السر لازم تكون 10 حروف على الأقل', field);
  }
  return v;
}

// Positive integer from a path/query string; null if not a clean positive int.
export function idParam(s) {
  return /^[1-9]\d{0,9}$/.test(String(s)) ? Number(s) : null;
}

export const KINDS = ['new', 'review'];
export const RATINGS = ['excellent', 'good', 'repeat'];
export const ATTENDANCE = ['present', 'absent'];

export function entry(e, i) {
  const p = (k) => `entries[${i}].${k}`;
  object(e, ['kind', 'start_surah', 'start_ayah', 'end_surah', 'end_ayah', 'rating'],
    ['kind', 'start_surah', 'start_ayah', 'end_surah', 'end_ayah']);
  if (e.rating === undefined || e.rating === null) throw validation('التقييم مطلوب', p('rating'));
  const out = {
    kind: oneOf(e.kind, KINDS, p('kind')),
    start_surah: int(e.start_surah, p('start_surah'), 1, 114),
    start_ayah: int(e.start_ayah, p('start_ayah'), 1),
    end_surah: int(e.end_surah, p('end_surah'), 1, 114),
    end_ayah: int(e.end_ayah, p('end_ayah'), 1),
    rating: oneOf(e.rating, RATINGS, p('rating')),
  };
  for (const side of ['start', 'end']) {
    const max = ayahsIn(out[`${side}_surah`]);
    if (out[`${side}_ayah`] > max) {
      throw validation(`رقم الآية ${out[`${side}_ayah`]} أكبر من عدد آيات السورة (${max})`, p(`${side}_ayah`));
    }
  }
  const a = absIndex(out.start_surah, out.start_ayah);
  const b = absIndex(out.end_surah, out.end_ayah);
  if (a > b) throw validation('بداية المقطع لازم تكون قبل نهايته', p('start_ayah'));
  out.ayah_count = b - a + 1;
  return out;
}
