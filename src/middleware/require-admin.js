// Middleware ini membaca hasil autentikasi backend, bukan role kiriman browser.
export function requireAdmin(req, res, next) {
  // Jaga-jaga kalau middleware ini kepasang tanpa requireAuth sebelumnya.
  if (!req.authUser) {
    return res.status(401).json({
      error: { code: "UNAUTHORIZED", message: "Silakan masuk untuk melanjutkan." },
    });
  }

  // Yang boleh lanjut cuma akun ADMIN dari data user yang sudah dicek server.
  if (req.authUser.role !== "ADMIN") {
    return res.status(403).json({
      error: { code: "FORBIDDEN", message: "Akses khusus admin." },
    });
  }

  // Lolos cek role, lanjut ke endpoint admin berikutnya.
  return next();
}
