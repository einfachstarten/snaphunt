export class AppError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what: string) => new AppError(404, `${what} not found`, 'NOT_FOUND');
export const badRequest = (msg: string) => new AppError(400, msg, 'BAD_REQUEST');
export const unauthorized = () => new AppError(401, 'Not authenticated', 'UNAUTHORIZED');
export const forbidden = (msg = 'Forbidden') => new AppError(403, msg, 'FORBIDDEN');
export const conflict = (msg: string) => new AppError(409, msg, 'CONFLICT');
