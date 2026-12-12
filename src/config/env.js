import "dotenv/config";

const required = [
  "DATABASE_URL",
  "SMTP_HOST",
  "SMTP_USER",
  "SMTP_PASS",
  "EMAIL_FROM",
  "OTP_SECRET",
  "JWT_SECRET",
  "APP_URL",
];

export function validateEnvironment(env = process.env) {
  const missing = required.filter((key) => !env[key]?.trim());
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }

  for (const key of ["OTP_SECRET", "JWT_SECRET"]) {
    if (Buffer.byteLength(env[key], "utf8") < 32) {
      throw new Error(`${key} must contain at least 32 bytes`);
    }
  }

  const appUrl = new URL(env.APP_URL);
  if (!new Set(["http:", "https:"]).has(appUrl.protocol)) {
    throw new Error("APP_URL must use HTTP or HTTPS");
  }

  const smtpPort = Number(env.SMTP_PORT || 587);
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
    throw new Error("SMTP_PORT must be a valid port number");
  }

  return { appUrl: appUrl.origin, smtpPort };
}

export const authConfig = validateEnvironment();
