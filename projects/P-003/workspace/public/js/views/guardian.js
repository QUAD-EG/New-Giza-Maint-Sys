import { get } from '../api.js';
import { h, clear, skeleton, emptyState, errorState, tile, fmtDate, ratingChip, attendChip, alertBox } from '../ui.js';
import { surahName } from '../surahs.js';

export const rangeText = (e) => {
  const a = `${surahName(e.start_surah)} ${e.start_ayah}`; const b = `${surahName(e.end_surah)} ${e.end_ayah}`;
  return e.start_surah === e.end_surah ? `${surahName(e.start_surah)} من آية ${e.start_ayah} إلى ${e.end_ayah}` : `من ${a} إلى ${b}`;
};

export async function guardianHome(ctx) {
  const { main } = ctx;
  main.append(h('h1', null, 'طلابي'));
  const body = h('div'); main.append(body);
  const load = async () => {
    clear(body).append(skeleton(3));
    try {
      const { students } = await get('/api/me/students');
      if (!ctx.alive()) return;
      clear(body);
      if (!students.length) { body.append(emptyState('مفيش طلاب مرتبطين بحسابك. تواصل مع المركز.')); return; }
      body.append(h('ul', { class: 'list list-grid', 'aria-label': 'قائمة الطلاب' }, students.map((s) => h('li', null,
        h('h2', null, s.full_name), h('p', { class: 'muted' }, `الحلقة: ${s.halaqa_name}`),
        h('a', { class: 'btn btn-secondary', href: `#/g/s/${s.id}`, 'aria-label': `عرض تقدم الطالب ${s.full_name}` }, 'عرض التقدم')))));
    } catch (e) { if (ctx.alive()) clear(body).append(errorState(e.status === 0 ? e.message : 'تعذر تحميل البيانات.', load)); }
  };
  await load();
}

export async function guardianProgress(ctx) {
  const { main } = ctx; const id = ctx.args[0];
  ctx.back('#/g');
  const body = h('div'); main.append(body);
  const load = async () => {
    clear(body).append(h('h1', null, 'تقدم الطالب'), skeleton(3));
    try {
      const p = await get(`/api/students/${id}/progress`);
      if (!ctx.alive()) return;
      clear(body).append(h('h1', null, `تقدم ${p.student.full_name}`), h('p', { class: 'muted' }, `آخر 30 يوم: من ${p.from} إلى ${p.to} (بتوقيت القاهرة)`));
      if (p.empty) { body.append(emptyState('مفيش تسجيلات في آخر 30 يوم لهذا الطالب.')); return; }
      const t = p.totals;
      body.append(h('div', { class: 'tiles' }, tile('أيام الحضور', t.present), tile('أيام الغياب', t.absent), tile('آيات حفظ جديد', t.new_ayat), tile('آيات مراجعة', t.review_ayat),
        tile('ممتاز', t.ratings.excellent), tile('جيد', t.ratings.good), tile('يحتاج إعادة', t.ratings.repeat)));
      body.append(h('h2', null, 'التسجيل اليومي'), h('ul', { class: 'list', 'aria-label': 'التسجيل اليومي من الأحدث' }, [...p.days].reverse().map((d) => {
        const flagged = d.attendance === 'absent' && d.entries.length > 0;
        return h('li', { class: 'day' }, h('h3', null, fmtDate(d.date)),
          h('div', { class: 'entry-line' }, attendChip(d.attendance), flagged && h('span', { class: 'chip chip-warn' }, 'غائب وفيه حفظ مسجل')),
          d.entries.length === 0 ? h('p', { class: 'muted' }, 'لا توجد مقاطع مسجلة.') : d.entries.map((e) =>
            h('div', { class: 'entry-line' }, h('strong', null, e.kind === 'new' ? 'حفظ جديد:' : 'مراجعة:'), rangeText(e), `(${e.ayah_count} آية)`, ratingChip(e.rating))));
      })));
    } catch (e) {
      if (!ctx.alive()) return;
      clear(body).append(h('h1', null, 'تقدم الطالب'));
      if (e.status === 403) body.append(alertBox('error', 'مش مسموح لك تشوف بيانات الطالب ده.'), h('a', { class: 'btn btn-secondary', href: '#/g' }, 'رجوع لقائمة الطلاب'));
      else body.append(errorState(e.status === 0 ? e.message : 'تعذر تحميل التقدم.', load));
    }
  };
  await load();
}
