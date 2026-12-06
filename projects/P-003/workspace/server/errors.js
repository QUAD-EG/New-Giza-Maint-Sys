export class AppError extends Error {
  constructor(status, code, messageAr, field, extra) {
    super(messageAr);
    this.status = status;
    this.code = code;
    this.field = field;
    this.extra = extra;
  }
}
export const notFound = (m) => new AppError(404, 'NOT_FOUND', m || 'غير موجود');
export const forbidden = () => new AppError(403, 'FORBIDDEN', 'غير مصرح لك بهذا الإجراء');
export const validation = (msg, field) => new AppError(400, 'VALIDATION', msg, field);
