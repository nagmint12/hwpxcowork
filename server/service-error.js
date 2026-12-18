export class ServiceError extends Error {
  constructor(code, message, status = 400, extra = null) {
    super(message);
    this.code = code;
    this.status = status;
    if (extra) this.extra = extra;
  }
}
