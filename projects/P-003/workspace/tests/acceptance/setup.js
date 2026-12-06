import { startApp } from '../helpers.js';

// Shared fixture for acceptance tests (reuses tests/helpers.js):
// director1; teacher1 -> halaqa A (student s1, guardian g1 mobile 01000000001);
// teacher2 -> halaqa B (student s2, guardian g2 mobile 01000000002).
export async function setup(extra) {
  const app = await startApp(extra);
  app.addUser('director1', 'director'); app.addUser('teacher1', 'teacher'); app.addUser('teacher2', 'teacher');
  const d = app.client(); await d.login('director1');
  const users = (await d.get('/api/users?role=teacher')).json.users;
  const t1 = users.find((u) => u.username === 'teacher1').id;
  const t2 = users.find((u) => u.username === 'teacher2').id;
  const hA = (await d.post('/api/halaqat', { name: 'A', teacher_id: t1 })).json.id;
  const hB = (await d.post('/api/halaqat', { name: 'B', teacher_id: t2 })).json.id;
  const s1 = (await d.post('/api/students', { full_name: 'Student One', halaqa_id: hA, guardian_mobiles: ['01000000001'], guardian_names: { '01000000001': 'G One' } })).json.id;
  const s2 = (await d.post('/api/students', { full_name: 'Student Two', halaqa_id: hB, guardian_mobiles: ['01000000002'], guardian_names: { '01000000002': 'G Two' } })).json.id;
  const gs = (await d.get('/api/guardians')).json.guardians;
  const g1 = gs.find((g) => g.mobile === '01000000001').id;
  const g2 = gs.find((g) => g.mobile === '01000000002').id;
  return { app, d, t1, t2, hA, hB, s1, s2, g1, g2 };
}

export const ENTRY = { kind: 'new', start_surah: 2, start_ayah: 1, end_surah: 2, end_ayah: 5, rating: 'good' };
