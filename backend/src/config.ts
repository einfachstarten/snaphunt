export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  host: '0.0.0.0',
  databaseUrl: process.env.DATABASE_URL || 'postgresql://snaphunt:snaphunt@localhost:5432/snaphunt',
  sessionSecret: process.env.SESSION_SECRET || 'dev-secret-change-me',
  sessionCookieName: 'snaphunt_session',
  uploadDir: process.env.UPLOAD_DIR || './uploads',
  isDev: process.env.NODE_ENV !== 'production',
} as const;
