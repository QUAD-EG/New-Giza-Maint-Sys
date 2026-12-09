'use strict';
process.env.DEMO = '1';
const bcrypt = require('bcryptjs');
const { db } = require('../src/db');
const u = db.prepare("SELECT id FROM users WHERE username='demo_new'").get();
if (!u) {
  db.prepare('INSERT INTO users (name, username, pin_hash, role, branch_id, profile_complete) VALUES (?,?,?,?,?,0)')
    .run('مستخدم جديد', 'demo_new', bcrypt.hashSync('7777', 10), 'requester', 1);
}
console.log(JSON.stringify(db.prepare("SELECT username, role, profile_complete FROM users WHERE username='demo_new'").get()));
