'use strict';

// ينشئ بيانات تجريبية واقعية في قاعدة البيانات التجريبية (demo.db)
// يُستدعى تلقائياً من start-demo.vbs و start maint system.bat — لا يلمس البيانات الحقيقية
const path = require('path');
const config = require('./src/config');
if (!config.demo || path.basename(config.dbPath).toLowerCase() !== 'demo.db') {
  throw new Error('[تجريبي] seed-demo.js يعمل فقط على data/demo.db في وضع DEMO=1 — قاعدة الإنتاج maintenance.db محمية.');
}
const bcrypt = require('bcryptjs');
const { db, token } = require('./src/db');
const demoAdminPin = String(config.adminPin || '1234');
console.log('[تجريبي] جاري تجهيز البيانات التجريبية...');

db.transaction(() => {
  db.exec('DELETE FROM purchase_requests');
  db.exec('DELETE FROM inventory');
  db.exec('DELETE FROM spare_parts');
  db.exec('DELETE FROM ticket_actions');
  db.exec('DELETE FROM tickets');
  db.exec('DELETE FROM equipment');
  db.exec('DELETE FROM branches');
  db.exec("DELETE FROM users WHERE id <> 1");
  db.exec("DELETE FROM sqlite_sequence WHERE name IN ('branches','equipment','users','tickets','ticket_actions','spare_parts','purchase_requests','inventory')");

  const insBranch = db.prepare('INSERT INTO branches (name, code, address) VALUES (?,?,?)');
  const branchIds = [
    ['كافيه النخيل - التحرير', 'CAI-01', 'شارع التحرير، القاهرة'],
    ['كافيه النخيل - الزمالك', 'CAI-02', 'شارع 26 يوليو، الزمالك'],
    ['مطعم البيت الشامي', 'RES-01', 'شارع المعادي، القاهرة'],
  ].map((r) => Number(insBranch.run(...r).lastInsertRowid));

  const insEq = db.prepare(`
    INSERT INTO equipment (branch_id, name, model, serial, asset_code, location, qr_token)
    VALUES (?,?,?,?,?,?,?)
  `);
  const eqData = [
    [1, 'ماكينة قهوة إسبريسو', 'La Marzocco Linea', 'LM-88231', 'AST-C001', 'البار الرئيسي'],
    [1, 'طاحونة قهوة', 'Mazzer Major', 'MZ-10293', 'AST-C002', 'البار الرئيسي'],
    [1, 'ثلاجة عرض الحلويات', 'Polar Display', 'PL-44720', 'AST-C003', 'واجهة الكافيه'],
    [1, 'مكيف سبليت', 'Daikin FTXS', 'DK-20914', 'AST-C004', 'الصالة'],
    [2, 'ماكينة قهوة إسبريسو', 'La Marzocco Mini', 'LM-55410', 'AST-Z001', 'البار'],
    [2, 'غسالة صحون', 'Hobart FX', 'HB-77120', 'AST-Z002', 'المطبخ'],
    [2, 'مكيف سبليت', 'LG Artcool', 'LG-33190', 'AST-Z003', 'الصالة'],
    [3, 'فرن كهربائي', 'Rational iCombi', 'RT-90021', 'AST-R001', 'المطبخ الرئيسي'],
    [3, 'شواية فحم', 'Grill Master', 'GM-12043', 'AST-R002', 'المطبخ'],
    [3, 'ثلاجة تخزين', 'Carrier Cool', 'CR-66011', 'AST-R003', 'المخازن'],
  ];
  const eqIds = eqData.map((r) => Number(insEq.run(branchIds[r[0] - 1], r[1], r[2], r[3], r[4], r[5], token()).lastInsertRowid));

  // S2: يضمن أن admin التجريبي يستخدم PIN التجريبية حتى لو أُنشئ demo.db بـ ADMIN_PIN الإنتاجي.
  const adminRow = db.prepare("SELECT id FROM users WHERE LOWER(username) = 'admin'").get();
  if (adminRow) {
    db.prepare("UPDATE users SET pin_hash = ?, role = 'manager', active = 1 WHERE id = ?")
      .run(bcrypt.hashSync(demoAdminPin, 10), adminRow.id);
  } else {
    db.prepare(`INSERT INTO users (name, username, pin_hash, role, full_name, phone, job_title, profile_complete, active)
      VALUES (?,?,?,?,?,?,?,1,1)`)
      .run('مدير الصيانة', 'admin', bcrypt.hashSync(demoAdminPin, 10), 'manager', 'مدير الصيانة', '0100000000', 'مدير صيانة');
  }

  const insUser = db.prepare(`INSERT INTO users (name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete)
    VALUES (?,?,?,?,?,?,?,?,1)`);
  const users = [
    ['محمد فني', 'tech', '1111', 'technician', 1],
    ['أحمد فني', 'tech2', '2222', 'technician', 2],
    ['سارة مسؤولة الفرع', 'reception', '3333', 'requester', 1],
    ['محمود مشرف فني', 'super', '6666', 'supervisor', 1],
    ['إدارة المصروفات', 'expenses', '777777', 'expenses_manager', 1],
  ];
  const jobTitleFor = (role) => role === 'technician' ? 'فني صيانة'
    : role === 'expenses_manager' ? 'إدارة المصروفات' : 'مسؤول فرع';
  const userIds = users.map((u) => Number(insUser.run(u[0], u[1], bcrypt.hashSync(u[2], 10), u[3], branchIds[u[4] - 1], u[0], '01000000000', jobTitleFor(u[3])).lastInsertRowid));

  const insTicket = db.prepare(`
    INSERT INTO tickets (code, branch_id, equipment_id, requester_name, requester_role, requester_phone,
      maintenance_type, symptoms, fault_description, status, assigned_to, confirm_token, requester_key, requester_user_id,
      resolution_note, created_at, assigned_at, closed_at, confirmed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now', ?), datetime('now', ?), datetime('now', ?), datetime('now', ?))
  `);
  const insAction = db.prepare(`
    INSERT INTO ticket_actions (ticket_id, action, actor, note, created_at)
    VALUES (?,?,?,?, datetime('now', ?))
  `);
  const insPart = db.prepare('INSERT INTO spare_parts (ticket_id, part_no, name, qty, notes) VALUES (?,?,?,?,?)');
  const insPurchase = db.prepare(`
    INSERT INTO purchase_requests (ticket_id, part_no, name, qty, notes, status, requested_by)
    VALUES (?,?,?,?,?,?,?)
  `);
  const insInventory = db.prepare(`
    INSERT INTO inventory (name, part_code, unit, quantity, description, branch_id)
    VALUES (?,?,?,?,?,?)
  `);
  [
    ['ثرموستات ماكينة قهوة', 'TH-240', 'عدد', 12, 'لماكينات الإسبريسو', branchIds[0]],
    ['شريط ليد', 'LED-12', 'علبة', 0, 'لواجهة الثلاجات', branchIds[0]],
    ['زيت شواية', 'OIL-05', 'كيلو', 8, 'للشوايات', branchIds[2]],
    ['منظف مبخر', 'CL-02', 'علبة', 2, 'عام لكل الفروع', null],
    ['شبكة شواية', 'GR-111', 'كرتونة', 3, 'كرتونة 4 قطع', branchIds[2]],
  ].forEach((r) => insInventory.run(...r));

  const tickets = [
    { eq: 0, who: 'سارة مسؤولة الفرع', role: 'مسؤولة الفرع', type: 'طارئة', status: 'confirmed', tech: 0,
      sym: 'الماكينة لا تبرد وتصدر صوت طنين مستمر', desc: 'تسريب بسيط حول وحدة التبريد', age: '-72 hours',
      note: 'تم تغيير الثرموستات وتنظيف المبخر واختبار الماكينة لمدة ساعة' },
    { eq: 7, who: 'محمود الشيف', role: 'شيف', type: 'طارئة', status: 'pending_confirmation', tech: 0,
      sym: 'الفرن لا يصل إلى درجة الحرارة المطلوبة', desc: 'الشاشة تعرض خطأ E4', age: '-26 hours',
      note: 'تم استبدال عنصر التسخين وإعادة معايرة الثرموستات' },
    { eq: 2, who: 'سارة مسؤولة الفرع', role: 'مسؤولة الفرع', type: 'دورية', status: 'awaiting_part', tech: 0,
      sym: 'إضاءة الواجهة ضعيفة وبعض المصابيح لا تعمل', desc: '', age: '-6 hours', note: '' },
    { eq: 3, who: 'عامل الصالة', role: 'عامل صالة', type: 'طارئة', status: 'new', tech: null,
      sym: 'المكيف لا يبرد نهائياً ويخرج هواء دافئ', desc: 'منذ الصباح', age: '-1 hours', note: '' },
    { eq: 5, who: 'منى مسؤولة المطبخ', role: 'مسؤولة مطبخ', type: 'دورية', status: 'assigned', tech: 1,
      sym: 'غسالة الصحون لا تصرف المياه بشكل صحيح', desc: 'وجود رائحة غير مستحبة', age: '-9 hours', note: '' },
    { eq: 8, who: 'محمود الشيف', role: 'شيف', type: 'دورية', status: 'confirmed', tech: 1,
      sym: 'الشواية تحتاج تنظيف وصيانة دورية', desc: '', age: '-120 hours',
      note: 'تم تنظيف الشواية وفحص الغاز واستبدال الشبكات' },
    { eq: 4, who: 'عامل البار', role: 'عامل بار', type: 'دورية', status: 'false_alarm', tech: null,
      sym: 'ماكينة القهوة تحتاج معايرة يومية', desc: 'تبين أن الماكينة تعمل بشكل طبيعي', age: '-2 hours', note: '' },
    { eq: 1, who: 'سارة مسؤولة الفرع', role: 'مسؤولة الفرع', type: 'طارئة', status: 'in_progress', tech: 0,
      sym: 'الطاحونة لا تطحن وتتوقف بعد ثوانٍ', desc: 'صوت احتكاك غريب', age: '-4 hours', note: '' },
  ];

  const offset = (age, add) => {
    const n = parseInt(age, 10) - add;
    return `${n} hours`;
  };

  tickets.forEach((t, i) => {
    const code = `MT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(1200 + i).padStart(4, '0')}`;
    const eqBranch = branchIds[[1, 1, 1, 1, 2, 2, 2, 3, 3, 3][t.eq] - 1];
    const techId = t.tech === null ? null : userIds[t.tech];
    const closed = ['pending_confirmation', 'confirmed'].includes(t.status);
    const confirmed = t.status === 'confirmed';

    const id = Number(insTicket.run(
      code, eqBranch, eqIds[t.eq], t.who, t.role, '01000000000', t.type,
      t.sym, t.desc, t.status, techId, token(), token(18), userIds[2], t.note,
      t.age, offset(t.age, -3), closed ? offset(t.age, -5) : '', confirmed ? offset(t.age, -6) : ''
    ).lastInsertRowid);

    insAction.run(id, 'new', t.who, 'تم إنشاء البلاغ', t.age);
    if (techId) insAction.run(id, 'assigned', 'مدير الصيانة', 'تم إسناد الطلب للفني', offset(t.age, -3));
    if (['in_progress', 'pending_confirmation', 'confirmed'].includes(t.status))
      insAction.run(id, 'in_progress', t.tech === 0 ? 'محمد فني' : 'أحمد فني', 'بدأ تنفيذ الصيانة', offset(t.age, -4));
    if (closed) insAction.run(id, 'closed', t.tech === 0 ? 'محمد فني' : 'أحمد فني', t.note, offset(t.age, -5));
    if (confirmed) insAction.run(id, 'confirmed', t.who, 'تم تأكيد اتمام الصيانة', offset(t.age, -6));
    if (t.status === 'awaiting_part') insAction.run(id, 'awaiting_part', 'محمد فني', 'طلب قطعة غيار — بانتظار الموافقة', offset(t.age, -2));
    if (t.status === 'false_alarm') insAction.run(id, 'false_alarm', 'محمد فني', 'البلاغ إشعار خاطيء', offset(t.age, -1));

    if (i === 0) { insPart.run(id, 'TH-240', 'ثرموستات', 1, 'لماكينة الإسبريسو'); insPart.run(id, 'CL-02', 'سائل تنظيف المبخر', 2, ''); }
    if (i === 1) insPart.run(id, 'HT-880', 'عنصر تسخين فرن', 1, 'مقاومة 220 فولت');
    if (i === 5) insPart.run(id, 'GR-111', 'شبكة شواية', 3, '');

    if (i === 0 || i === 2 || i === 5) {
      insPurchase.run(id,
        ['TH-240', 'LED-12', 'GR-111'][[0, 2, 5].indexOf(i)],
        ['ثرموستات', 'شريط ليد للواجهة', 'شبكة شواية'][[0, 2, 5].indexOf(i)],
        [1, 4, 3][[0, 2, 5].indexOf(i)],
        ['لماكينة الإسبريسو', 'لثلاجة العرض', 'للشواية'][[0, 2, 5].indexOf(i)],
        ['purchased', 'pending', 'approved'][[0, 2, 5].indexOf(i)],
        'محمد فني');
    }
  });
})();

console.log('[تجريبي] تم تجهيز: 3 فروع، 10 معدات، 6 مستخدمين (admin/' + demoAdminPin + ' + 5 حسابات)، 8 بلاغات بحالات مختلفة.');
