class FaceServiceUnavailableError extends Error {
  constructor(message, cause) {
    super(message, { cause });
    this.name = 'FaceServiceUnavailableError';
    this.statusCode = 503;
    this.code = 'FACE_SERVICE_UNAVAILABLE';
  }
}

async function callFaceService(path, options = {}) {
  const baseUrl = process.env.FACE_SERVICE_URL || 'http://127.0.0.1:3006';
  const timeoutMs = Number(process.env.FACE_SERVICE_TIMEOUT_MS || 15000);
  const token = process.env.INTERNAL_SERVICE_TOKEN
    || (process.env.NODE_ENV === 'production' ? '' : 'dev-only-internal-service-token');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new Error('FACE_SERVICE_TIMEOUT_MS must be a positive integer');
  }
  if (Buffer.byteLength(token) < 32) {
    throw new FaceServiceUnavailableError('INTERNAL_SERVICE_TOKEN chưa được cấu hình hợp lệ');
  }

  let url;
  try {
    url = new URL(path, baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Invalid Face Service URL');
    }
  } catch (error) {
    throw new FaceServiceUnavailableError('FACE_SERVICE_URL chưa được cấu hình hợp lệ', error);
  }

  let response;
  try {
    response = await fetch(url, {
      method: options.method || 'GET',
      headers: {
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        'X-Internal-Service-Token': token,
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new FaceServiceUnavailableError('Face Service hiện không khả dụng', error);
  }

  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    throw new FaceServiceUnavailableError('Face Service trả về phản hồi không hợp lệ', error);
  }
  if (response.ok) return payload;
  const detail = payload && typeof payload.detail === 'object' ? payload.detail : payload;
  const message = detail && typeof (detail.message || detail.error) === 'string'
    ? (detail.message || detail.error)
    : 'Face Service từ chối yêu cầu';
  const error = new Error(message);
  error.statusCode = response.status >= 500 ? 503 : response.status;
  error.code = detail && typeof detail.code === 'string'
    ? detail.code
    : (response.status >= 500 ? 'FACE_SERVICE_UNAVAILABLE' : undefined);
  if (response.status >= 500) error.message = 'Face Service hiện không khả dụng';
  throw error;
}

module.exports = { callFaceService, FaceServiceUnavailableError };
