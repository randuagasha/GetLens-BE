// Error ini aman dikirim ke client; detail mentah tetap masuk jalur log umum.
export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
