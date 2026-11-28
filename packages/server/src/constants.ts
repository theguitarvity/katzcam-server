/** Fixed values of the server. */
export const DEFAULT_PORT = 8080;
export const LOOPBACK = '127.0.0.1';
export const ADMIN_USERNAME = 'admin';
export const SESSION_COOKIE = 'katzcam';
export const SESSION_SECONDS = 7 * 24 * 60 * 60;
export const LOGIN_ATTEMPTS = 8;
export const LOGIN_WINDOW_MS = 60_000;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_NAME_LENGTH = 60;
export const MAX_JSON_BYTES = 64 * 1024;
export const DIAGNOSIS_SECONDS = 6;
/** A viewer too far behind loses frames instead of piling them up. */
export const MAX_VIDEO_BACKLOG = 8_000_000;
export const MAX_AUDIO_BACKLOG = 64_000;
export const CERTIFICATE_DAYS = 397;
