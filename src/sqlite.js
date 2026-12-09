'use strict';

// غلاف صغير حول node:sqlite المدمج في Node.js (لا يحتاج أي تجميع أو حزم إضافية)
// يوفّر نفس الواجهة اللي استخدمناها مع better-sqlite3
const { DatabaseSync } = require('node:sqlite');

class Database {
  constructor(filePath) {
    this._db = new DatabaseSync(filePath);
  }
  pragma(statement) { this._db.exec(`PRAGMA ${statement}`); }
  exec(sql) { return this._db.exec(sql); }
  prepare(sql) {
    const stmt = this._db.prepare(sql);
    return {
      run: (...args) => stmt.run(...args),
      get: (...args) => stmt.get(...args),
      all: (...args) => stmt.all(...args),
    };
  }
  transaction(fn) {
    return (...args) => {
      this._db.exec('BEGIN');
      try {
        const result = fn(...args);
        this._db.exec('COMMIT');
        return result;
      } catch (err) {
        this._db.exec('ROLLBACK');
        throw err;
      }
    };
  }
  close() { this._db.close(); }
}

module.exports = Database;
