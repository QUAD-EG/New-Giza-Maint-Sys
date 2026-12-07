/*
 * Booking request validation for the internal test page (P-005, screen S-1).
 * Contract: arch.json client_contracts.CC-1 (validate_booking).
 *
 * Plain browser script: no DOM access, no network calls, no storage.
 * Loaded before app.js. Exposes window.BookingValidation (also globalThis
 * when no window exists, so node:test can load it in a vm context).
 */
(function (root) {
  'use strict';

  var NAME_MIN = 2;
  var NAME_MAX = 100;
  var PHONE_RE = /^\+?[0-9]{8,15}$/;
  var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  var LETTER_RE = /^\p{L}$/u;
  var MARK_RE = /^\p{M}$/u;
  var ARABIC_OR_LATIN_RE = /^[\p{Script=Arabic}\p{Script=Latin}]$/u;

  // Missing values count as empty strings.
  function text(value) {
    return value === undefined || value === null ? '' : String(value);
  }

  // Name normalisation (CC-1): trim, then replace every whitespace run with one space.
  function normaliseName(raw) {
    return text(raw).trim().replace(/\s+/g, ' ');
  }

  // Phone normalisation (CC-1): remove every space (U+0020) and hyphen (U+002D).
  function stripPhoneSeparators(raw) {
    return text(raw).replace(/[ -]/g, '');
  }

  // A name code point is a single space, a letter in Arabic or Latin script,
  // or a combining mark. Arabic-Indic and ASCII digits are rejected.
  function isNameCodePoint(ch) {
    if (ch === ' ') return true;
    if (LETTER_RE.test(ch)) return ARABIC_OR_LATIN_RE.test(ch);
    return MARK_RE.test(ch);
  }

  // Returns { value } or { code } with code: required | length | chars.
  function checkName(raw) {
    var value = normaliseName(raw);
    if (value === '') return { code: 'required' };
    var points = Array.from(value);
    if (points.length < NAME_MIN || points.length > NAME_MAX) return { code: 'length' };
    for (var i = 0; i < points.length; i += 1) {
      if (!isNameCodePoint(points[i])) return { code: 'chars' };
    }
    return { value: value };
  }

  // Returns { value } or { code } with code: required | format.
  // Value is the trimmed input as entered (design spec). See stage.json approval_reason
  // for the open conflict with arch.json AA-4 (normalised phone in the result).
  function checkPhone(raw) {
    if (stripPhoneSeparators(raw) === '') return { code: 'required' };
    if (!PHONE_RE.test(stripPhoneSeparators(raw))) return { code: 'format' };
    return { value: text(raw).trim() };
  }

  // Returns { value } or { code } with code: required | invalid | past.
  // today must be YYYY-MM-DD (local date passed in by the caller).
  function checkDate(raw, today) {
    if (!DATE_RE.test(text(today))) throw new TypeError('today must be YYYY-MM-DD');
    var input = text(raw);
    if (input === '') return { code: 'required' };
    var m = DATE_RE.exec(input);
    if (!m) return { code: 'invalid' };
    var year = Number(m[1]);
    var month = Number(m[2]);
    var day = Number(m[3]);
    var date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      return { code: 'invalid' };
    }
    // Both strings are YYYY-MM-DD, so string order equals date order.
    if (input < text(today)) return { code: 'past' };
    return { value: input };
  }

  // CC-1 validate_booking.
  // input: { name, phone, preferredDate, today }
  // output: { ok, values: {name, phone, preferredDate} | null, errors: {field: code} }
  function validateBooking(input) {
    var src = input || {};
    var name = checkName(src.name);
    var phone = checkPhone(src.phone);
    var date = checkDate(src.preferredDate, src.today);
    var errors = {};
    if (name.code) errors.name = name.code;
    if (phone.code) errors.phone = phone.code;
    if (date.code) errors.preferredDate = date.code;
    var ok = Object.keys(errors).length === 0;
    return {
      ok: ok,
      values: ok ? { name: name.value, phone: phone.value, preferredDate: date.value } : null,
      errors: errors,
    };
  }

  root.BookingValidation = Object.freeze({
    validate_booking: validateBooking,
    normaliseName: normaliseName,
    stripPhoneSeparators: stripPhoneSeparators,
  });
})(typeof window !== 'undefined' ? window : globalThis);
