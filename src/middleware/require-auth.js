import { COOKIE_NAME, verifySessionToken } from "../utils/session.js";
import { findSessionUser } from "../services/auth.service.js";

function cookieValue(header, name) {
  for (const part of (header || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return null; }
  }
  return null;
}

export async function requireAuth(req, res, next) {
  const token = cookieValue(req.headers.cookie, COOKIE_NAME);
  const claims = verifySessionToken(token);
  if (!claims) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Silakan masuk untuk melanjutkan." } });
  try {
    const user = await findSessionUser(claims.sub);
    if (!user) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Sesi tidak berlaku. Silakan masuk kembali." } });
    req.authUser = user;
    return next();
  } catch (error) {
    return next(error);
  }
}
