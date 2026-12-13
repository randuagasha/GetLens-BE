import { getSessionToken, verifySessionToken } from "../utils/session.js";
import { findSessionUser } from "../services/auth.service.js";

export async function requireAuth(req, res, next) {
  // Cookie hanya sumber token; sesi tetap harus hidup di database.
  const token = getSessionToken(req.headers.cookie);
  const claims = verifySessionToken(token);
  if (!claims) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Silakan masuk untuk melanjutkan." } });
  try {
    // Cocokkan pemilik dan sid supaya token yang dicabut langsung mental.
    const user = await findSessionUser(claims.sub, claims.sid);
    if (!user) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Sesi tidak berlaku. Silakan masuk kembali." } });
    req.authUser = user;
    return next();
  } catch (error) {
    return next(error);
  }
}
