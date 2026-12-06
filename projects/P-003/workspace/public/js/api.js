// All network access goes through here. 401 (outside login) -> 'unauth' event so the app returns to login.
export class ApiError extends Error {
  constructor(status, code, message, field, extra) {
    super(message); this.status = status; this.code = code; this.field = field; this.extra = extra || {};
  }
}
export const NET_MSG = 'تعذر الاتصال. تأكد من الإنترنت وحاول تاني.';

export async function api(method, path, body, { auth = true } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method, credentials: 'same-origin',
      headers: { 'X-Requested-With': 'fetch', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new ApiError(0, 'NETWORK', NET_MSG); }
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (res.ok) return data;
  const e = (data && data.error) || {};
  const err = new ApiError(res.status, e.code || 'ERROR', e.message || 'حصل خطأ غير متوقع', e.field, e);
  if (res.status === 401 && auth) window.dispatchEvent(new CustomEvent('unauth'));
  throw err;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const put = (p, b) => api('PUT', p, b);
export const patch = (p, b) => api('PATCH', p, b);
