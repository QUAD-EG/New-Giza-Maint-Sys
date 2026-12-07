/*
 * Booking form controller for the internal test page (P-005, screen S-1).
 * DOM code only. Validation is in validate.js (window.BookingValidation).
 * No network calls, no storage. Entered values are written with textContent only.
 */
(function () {
  'use strict';

  var NAME_MSG = 'الاسم يجب أن يكون من 2 إلى 100 حرف عربي أو إنجليزي، والمسافات بين الكلمات فقط.';
  var DATE_MSG = 'اختر تاريخًا صحيحًا لا يكون قبل اليوم.';
  var SUMMARY_PREFIX = 'يرجى تصحيح الحقول التالية: ';
  var SCRIPT_ERROR = 'حدث خطأ أثناء التحقق. حاول مرة أخرى. لم يتم إرسال أي بيانات.';

  // Error code (from CC-1) to Arabic message, per field.
  var MESSAGES = {
    name: {
      required: 'الاسم مطلوب.',
      length: NAME_MSG,
      chars: NAME_MSG
    },
    phone: {
      required: 'رقم الهاتف مطلوب.',
      format: 'رقم الهاتف يجب أن يحتوي على من 8 إلى 15 رقمًا، ويجوز أن يبدأ بعلامة +، ولا يحتوي على حروف.'
    },
    preferredDate: {
      required: 'تاريخ الحجز مطلوب.',
      invalid: DATE_MSG,
      past: DATE_MSG
    }
  };

  var FIELDS = [
    { key: 'name', label: 'الاسم', inputId: 'f-name', hintId: 'h-name', errId: 'e-name' },
    { key: 'phone', label: 'رقم الهاتف', inputId: 'f-phone', hintId: 'h-phone', errId: 'e-phone' },
    { key: 'preferredDate', label: 'تاريخ الحجز المفضل', inputId: 'f-date', hintId: 'h-date', errId: 'e-date' }
  ];

  // True while the summary lists invalid field names (not the script-error text).
  var summaryShowsFields = false;

  function byId(id) {
    return document.getElementById(id);
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  // Local calendar date as YYYY-MM-DD.
  function todayString() {
    var d = new Date();
    return String(d.getFullYear()).padStart(4, '0') + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function readValues() {
    return {
      name: byId('f-name').value,
      phone: byId('f-phone').value,
      preferredDate: byId('f-date').value,
      today: todayString()
    };
  }

  function messageFor(field, code) {
    var message = MESSAGES[field.key][code];
    if (!message) {
      throw new Error('unknown error code: ' + field.key + ' ' + code);
    }
    return message;
  }

  function setFieldError(field, message) {
    var input = byId(field.inputId);
    var err = byId(field.errId);
    if (message) {
      err.textContent = message;
      err.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', field.hintId + ' ' + field.errId);
    } else {
      err.textContent = '';
      err.hidden = true;
      input.removeAttribute('aria-invalid');
      input.setAttribute('aria-describedby', field.hintId);
    }
  }

  // Applies a CC-1 result to every field. Returns the invalid fields in form order.
  function applyErrors(result) {
    var invalid = [];
    FIELDS.forEach(function (field) {
      var code = result.errors[field.key];
      if (code) {
        setFieldError(field, messageFor(field, code));
        invalid.push(field);
      } else {
        setFieldError(field, '');
      }
    });
    return invalid;
  }

  function setSummaryText(text) {
    var summary = byId('summary');
    if (summary.textContent !== text) {
      summary.textContent = text;
    }
    summary.hidden = false;
  }

  function showSummaryFields(invalid) {
    var names = invalid.map(function (field) {
      return field.label;
    });
    setSummaryText(SUMMARY_PREFIX + names.join('، ') + '.');
    summaryShowsFields = true;
  }

  function hideSummary() {
    var summary = byId('summary');
    summary.textContent = '';
    summary.hidden = true;
    summaryShowsFields = false;
  }

  function hideResult() {
    byId('result').hidden = true;
  }

  function showResult(values) {
    byId('r-name').textContent = values.name;
    byId('r-phone').textContent = values.phone;
    byId('r-date').textContent = values.preferredDate;
    var panel = byId('result');
    panel.hidden = false;
    panel.focus();
  }

  // Keeps the summary in step with the fields while it lists them.
  function refreshSummary() {
    var invalid = FIELDS.filter(function (field) {
      return byId(field.inputId).getAttribute('aria-invalid') === 'true';
    });
    if (invalid.length === 0) {
      hideSummary();
    } else {
      showSummaryFields(invalid);
    }
  }

  function onSubmit(event) {
    event.preventDefault();
    try {
      var result = window.BookingValidation.validate_booking(readValues());
      var invalid = applyErrors(result);

      if (!result.ok) {
        if (invalid.length === 0) {
          throw new Error('validation failed without field errors');
        }
        hideResult();
        showSummaryFields(invalid);
        byId(invalid[0].inputId).focus();
        return;
      }

      hideSummary();
      showResult(result.values);
    } catch (err) {
      // No data is sent in any path. Only the message and a console entry for QA.
      hideResult();
      setSummaryText(SCRIPT_ERROR);
      summaryShowsFields = false;
      if (window.console && typeof window.console.error === 'function') {
        window.console.error(err);
      }
    }
  }

  // Live re-check only for a field that is already marked invalid.
  function onFieldInput(field) {
    if (byId(field.inputId).getAttribute('aria-invalid') !== 'true') {
      return;
    }
    try {
      var result = window.BookingValidation.validate_booking(readValues());
      var code = result.errors[field.key];
      setFieldError(field, code ? messageFor(field, code) : '');
      if (summaryShowsFields) {
        refreshSummary();
      }
    } catch (err) {
      if (window.console && typeof window.console.error === 'function') {
        window.console.error(err);
      }
    }
  }

  function init() {
    // Services are static. The empty message shows only if the list has no items.
    byId('services-empty').hidden = byId('services-list').children.length > 0;

    // Dates before today are blocked by script as well as by the picker hint.
    byId('f-date').min = todayString();

    byId('booking-form').addEventListener('submit', onSubmit);

    FIELDS.forEach(function (field) {
      byId(field.inputId).addEventListener('input', function () {
        onFieldInput(field);
      });
    });
  }

  init();
})();
