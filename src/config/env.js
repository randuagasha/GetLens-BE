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

  // Proxy cuma dipercaya kalau alamatnya disebut satu-satu; wildcard sengaja ditolak.
  const trustedProxyIps = env.TRUSTED_PROXY_IPS?.trim()
    ? env.TRUSTED_PROXY_IPS.split(",").map((address) => address.trim())
    : [];
  if (trustedProxyIps.some((address) => !address || address === "*" || address.endsWith("/0"))) {
    throw new Error("TRUSTED_PROXY_IPS harus berisi alamat proxy tepercaya yang spesifik");
  }

  return { appUrl: appUrl.origin, smtpPort, trustedProxyIps };
}

export const authConfig = validateEnvironment();
