import { login, register, resendVerification, verifyEmail, revokeSession, AuthError } from "../services/auth.service.js";
import { publicAgreementDocuments } from "../services/agreements.js";
import { clearSessionCookie, getSessionToken, sessionCookie, verifySessionToken } from "../utils/session.js";

function fail(res, error) {
  const known = error instanceof AuthError;
  if (!known) console.error("Authentication request failed", { code: error?.code || "internal" });
  return res.status(known ? error.status : 500).json({
    error: {
      code: known ? error.code : "INTERNAL_ERROR",
      message: known ? error.message : "Permintaan belum dapat diproses. Coba lagi nanti.",
    },
  });
}

export const getAgreements = (_req, res) => res.json({ data: publicAgreementDocuments() });

export async function registerController(req, res) {
  try {
    const result = await register(req.body || {}, req);
    return res.status(202).json({ data: { email: result.email || String(req.body.email || "").trim().toLowerCase(), resendAfterSeconds: result.resendAfterSeconds || 60 } });
  } catch (error) { return fail(res, error); }
}

export async function verifyController(req, res) {
  try {
    await verifyEmail(req.body || {});
    return res.json({ data: { verified: true }, message: "Email berhasil diverifikasi. Silakan masuk." });
  } catch (error) { return fail(res, error); }
}

export async function resendController(req, res) {
  try {
    const result = await resendVerification(req.body?.email);
    return res.status(202).json({ data: { resendAfterSeconds: 60 }, message: result.message });
  } catch (error) { return fail(res, error); }
}

export async function loginController(req, res) {
  try {
    const result = await login(req.body || {});
    res.setHeader("Set-Cookie", sessionCookie(result.token));
    return res.json({ data: { user: result.user } });
  } catch (error) { return fail(res, error); }
}

export async function logoutController(req, res) {
  try {
    // Token tidak valid atau sudah kedaluwarsa tak bisa dipakai lagi, jadi cukup bersihkan cookie.
    const claims = verifySessionToken(getSessionToken(req.headers.cookie));
    if (claims) {
      // Cabut dulu di database; baru setelah sukses beri tahu browser untuk menghapus cookie.
      await revokeSession(claims.sub, claims.sid);
    }
    res.setHeader("Set-Cookie", clearSessionCookie());
    return res.json({ message: "Anda telah keluar." });
  } catch (error) { return fail(res, error); }
}

export function meController(req, res) {
  return res.json({ data: { user: req.authUser } });
}
