import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { getXenditPaymentSessionConfig, getXenditWebhookConfig } from "../config/xendit.js";
import { prisma } from "./prisma.js";
import { HttpError } from "../utils/http-error.js";

const paymentStatuses = new Set(["INITIATING", "PENDING", "PAID", "EXPIRED", "FAILED"]);
const adminPaymentInclude = {
  borrowing: { select: { id: true, userId: true, status: true, rentalStartAt: true, rentalEndAt: true, totalAmount: true, user: { select: { id: true, email: true } } } },
  webhookEvents: { orderBy: { receivedAt: "asc" } },
};

function missing(message) { throw new HttpError(404, "NOT_FOUND", message); }
function conflict(message) { throw new HttpError(409, "CONFLICT", message); }
function unavailable() { throw new HttpError(503, "PAYMENT_UNAVAILABLE", "Layanan pembayaran belum bisa dihubungi."); }

function cents(value) {
  const [whole, fraction = ""] = String(value).split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
}

function sameAmount(left, right) {
  try { return cents(left) === cents(right); }
  catch { return false; }
}

function safeCallbackToken(received, expected) {
  // Panjang dicek dulu karena timingSafeEqual menolak buffer yang ukurannya beda.
  if (typeof received !== "string" || !received || received.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(received), Buffer.from(expected));
}

function safeCheckoutUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && new Set(["checkout.xendit.co", "checkout-staging.xendit.co", "xen.to", "dev.xen.to"]).has(parsed.hostname);
  } catch { return false; }
}

async function xenditRequest(path, { method = "GET", body, secretKey } = {}) {
  try {
    // Secret key cuma dikirim server-ke-server dan tidak ikut disimpan atau dikirim ke client.
    const response = await fetch(`https://api.xendit.co${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${secretKey}:`).toString("base64")}`,
        "Content-Type": "application/json",
        ...(path.startsWith("/v3/") ? { "api-version": "2024-11-11" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10000),
    });
    const payload = await response.json().catch(() => null);
    return { response, payload };
  } catch {
    unavailable();
  }
}

function paymentPublic(payment) {
  // Response checkout cuma berisi info yang dibutuhkan user untuk melanjutkan pembayaran.
  return { id: payment.id, status: payment.status, amount: payment.amount, currency: payment.currency, checkoutUrl: payment.checkoutUrl, expiresAt: payment.expiresAt, createdAt: payment.createdAt };
}

export async function createPaymentSession(borrowingId, userId) {
  const config = getXenditPaymentSessionConfig();
  let attempt;
  try {
    attempt = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Borrowing" WHERE "id" = ${borrowingId} FOR UPDATE`;
      const borrowing = await tx.borrowing.findUnique({ where: { id: borrowingId }, include: { user: { select: { id: true } }, payments: true } });
      if (!borrowing || borrowing.userId !== userId) missing("Peminjaman tidak ditemukan.");
      if (borrowing.status !== "APPROVED_AWAITING_PAYMENT") conflict("Peminjaman belum siap dibayar atau sudah selesai diproses.");
      if (borrowing.payments.length) {
        const current = borrowing.payments[0];
        if (current.status === "PENDING" && current.expiresAt > new Date() && current.checkoutUrl) return { existing: current };
        if (current.status === "PAID") conflict("Pembayaran peminjaman ini sudah diterima.");
        if (current.status === "EXPIRED" || current.status === "FAILED") {
          // Percobaan baru hanya boleh setelah status terminal sudah dikonfirmasi provider.
          const retried = await tx.payment.update({
            where: { id: current.id },
            data: { referenceId: `getlens-${randomUUID()}`, providerSessionId: null, providerPaymentRequestId: null, providerPaymentId: null, checkoutUrl: null, amount: borrowing.totalAmount, currency: "IDR", status: "INITIATING", expiresAt: null, paidAt: null },
          });
          return { payment: retried, borrowing };
        }
        conflict("Sesi pembayaran sebelumnya sedang diproses atau menunggu callback Xendit.");
      }
      const referenceId = `getlens-${randomUUID()}`;
      const payment = await tx.payment.create({ data: { borrowingId, referenceId, amount: borrowing.totalAmount, currency: "IDR", status: "INITIATING" } });
      return { payment, borrowing };
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error?.code === "P2002") conflict("Sesi pembayaran sedang dibuat.");
    throw error;
  }
  if (attempt.existing) return paymentPublic(attempt.existing);

  const amount = Number(attempt.payment.amount);
  // ID peminjaman ikut pada URL supaya halaman return tahu transaksi mana yang perlu dicek.
  const returnUrl = new URL(config.returnUrl);
  returnUrl.searchParams.set("borrowingId", borrowingId);
  const { response, payload } = await xenditRequest("/sessions", {
    method: "POST",
    secretKey: config.secretKey,
    body: {
      reference_id: attempt.payment.referenceId,
      session_type: "PAY",
      mode: "PAYMENT_LINK",
      allow_save_payment_method: "DISABLED",
      amount,
      currency: "IDR",
      country: "ID",
      locale: "id",
      description: `Pembayaran peminjaman GetLens ${borrowingId.slice(0, 8)}`,
      success_return_url: returnUrl.toString(),
      cancel_return_url: returnUrl.toString(),
    },
  });
  if (!response.ok) {
    // API 4xx berarti request ditolak; 5xx bisa ambigu, jadi biarkan status INITIATING untuk rekonsiliasi.
    if (response.status >= 400 && response.status < 500) {
      await prisma.payment.updateMany({ where: { id: attempt.payment.id, status: "INITIATING" }, data: { status: "FAILED" } });
    }
    throw new HttpError(502, "PAYMENT_PROVIDER_ERROR", "Xendit belum bisa membuat sesi pembayaran.");
  }
  if (!payload || typeof payload.payment_session_id !== "string" || payload.reference_id !== attempt.payment.referenceId || payload.status !== "ACTIVE" || payload.currency !== "IDR" || !sameAmount(payload.amount, attempt.payment.amount) || !safeCheckoutUrl(payload.payment_link_url) || !Number.isFinite(Date.parse(payload.expires_at))) {
    throw new HttpError(502, "PAYMENT_PROVIDER_ERROR", "Respons sesi pembayaran dari Xendit tidak sesuai.");
  }

  await prisma.payment.updateMany({
    where: { id: attempt.payment.id, status: "INITIATING" },
    data: { status: "PENDING", providerSessionId: payload.payment_session_id, checkoutUrl: payload.payment_link_url, expiresAt: new Date(payload.expires_at) },
  });
  const saved = await prisma.payment.findUnique({ where: { id: attempt.payment.id } });
  return paymentPublic(saved);
}

function validateWebhookShape(body) {
  // Hanya dua event lifecycle Payment Session yang dipakai pada integrasi ini.
  if (!body || typeof body !== "object" || !["payment_session.completed", "payment_session.expired"].includes(body.event)) return null;
  const data = body.data;
  if (!data || typeof data !== "object" || typeof data.payment_session_id !== "string" || typeof data.reference_id !== "string") return null;
  return { eventType: body.event, sessionId: data.payment_session_id, referenceId: data.reference_id };
}

async function fetchAuthoritativePayment(config, input, payment) {
  // Callback hanya pemicu; nilai bisnis diambil ulang dari endpoint resmi Xendit.
  const sessionResult = await xenditRequest(`/sessions/${encodeURIComponent(input.sessionId)}`, { secretKey: config.secretKey });
  if (!sessionResult.response.ok || !sessionResult.payload) unavailable();
  const session = sessionResult.payload;
  if (session.payment_session_id !== input.sessionId || session.reference_id !== payment.referenceId || !sameAmount(session.amount, payment.amount) || session.currency !== payment.currency || session.session_type !== "PAY" || session.mode !== "PAYMENT_LINK") {
    throw new HttpError(400, "INVALID_WEBHOOK", "Data sesi pembayaran tidak cocok dengan catatan GetLens.");
  }
  if (input.eventType === "payment_session.expired") {
    if (session.status !== "EXPIRED") throw new HttpError(503, "PAYMENT_NOT_FINAL", "Status sesi belum final; Xendit bisa mengirim ulang callback.");
    return { status: "EXPIRED", providerPaymentRequestId: null, providerPaymentId: null, eventKey: createHash("sha256").update(`${input.eventType}|${input.sessionId}|${session.updated}|${session.status}`).digest("hex") };
  }

  if (session.status !== "COMPLETED") throw new HttpError(503, "PAYMENT_NOT_FINAL", "Status sesi belum final; Xendit bisa mengirim ulang callback.");
  const requestId = session.latest_payment_request_id || session.payment_request_id;
  if (typeof requestId !== "string") throw new HttpError(503, "PAYMENT_NOT_FINAL", "Referensi transaksi Xendit belum tersedia.");
  const requestResult = await xenditRequest(`/v3/payment_requests/${encodeURIComponent(requestId)}`, { secretKey: config.secretKey });
  if (!requestResult.response.ok || !requestResult.payload) unavailable();
  const request = requestResult.payload;
  if (request.reference_id !== payment.referenceId || request.currency !== payment.currency || !sameAmount(request.request_amount, payment.amount) || request.status !== "SUCCEEDED") {
    throw new HttpError(503, "PAYMENT_NOT_FINAL", "Transaksi Xendit belum terverifikasi berhasil.");
  }
  const paymentId = request.payment_id || request.latest_payment_id || session.payment_id;
  if (typeof paymentId !== "string") throw new HttpError(503, "PAYMENT_NOT_FINAL", "Referensi pembayaran Xendit belum tersedia.");
  const paymentResult = await xenditRequest(`/v3/payments/${encodeURIComponent(paymentId)}`, { secretKey: config.secretKey });
  if (!paymentResult.response.ok || !paymentResult.payload) unavailable();
  const authoritative = paymentResult.payload;
  if (authoritative.payment_id !== paymentId || authoritative.reference_id !== payment.referenceId || authoritative.currency !== payment.currency || !sameAmount(authoritative.request_amount, payment.amount) || authoritative.status !== "SUCCEEDED") {
    throw new HttpError(503, "PAYMENT_NOT_FINAL", "Status pembayaran belum terverifikasi berhasil.");
  }
  return {
    status: "PAID", providerPaymentRequestId: requestId, providerPaymentId: paymentId,
    eventKey: createHash("sha256").update(`${input.eventType}|${input.sessionId}|${paymentId}|${authoritative.updated || request.updated || session.updated}`).digest("hex"),
  };
}

export async function processXenditWebhook(body, receivedToken) {
  const config = getXenditWebhookConfig();
  if (!safeCallbackToken(receivedToken, config.webhookToken)) throw new HttpError(401, "INVALID_WEBHOOK", "Webhook pembayaran tidak terverifikasi.");
  const input = validateWebhookShape(body);
  if (!input) throw new HttpError(400, "INVALID_WEBHOOK", "Format webhook pembayaran tidak valid.");

  const payment = await prisma.payment.findUnique({ where: { referenceId: input.referenceId } });
  if (!payment) return { acknowledged: true, processed: false };
  if (payment.providerSessionId && payment.providerSessionId !== input.sessionId) throw new HttpError(400, "INVALID_WEBHOOK", "Sesi webhook tidak cocok dengan pembayaran.");
  const verified = await fetchAuthoritativePayment(config, input, payment);

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Payment" WHERE "id" = ${payment.id} FOR UPDATE`;
      const current = await tx.payment.findUnique({ where: { id: payment.id } });
      if (!current) missing("Pembayaran tidak ditemukan.");
      if (await tx.paymentWebhookEvent.findUnique({ where: { eventKey: verified.eventKey }, select: { id: true } })) return { acknowledged: true, processed: true, duplicate: true };

      await tx.paymentWebhookEvent.create({ data: { paymentId: current.id, eventKey: verified.eventKey, eventType: input.eventType, providerStatus: verified.status } });
      if (current.status !== "PAID" && ["PENDING", "INITIATING"].includes(current.status)) {
        const nextStatus = verified.status;
        await tx.payment.update({
          where: { id: current.id },
          data: {
            status: nextStatus,
            providerSessionId: current.providerSessionId || input.sessionId,
            providerPaymentRequestId: verified.providerPaymentRequestId,
            providerPaymentId: verified.providerPaymentId,
            ...(nextStatus === "PAID" ? { paidAt: new Date() } : {}),
          },
        });
        if (nextStatus === "PAID") {
          const borrowing = await tx.borrowing.findUnique({ where: { id: current.borrowingId }, select: { status: true } });
          if (borrowing?.status === "APPROVED_AWAITING_PAYMENT") {
            await tx.borrowingStatusHistory.create({ data: { borrowingId: current.borrowingId, performedById: null, fromStatus: borrowing.status, toStatus: "PAID", note: "Pembayaran Xendit diverifikasi server." } });
            await tx.borrowing.update({ where: { id: current.borrowingId }, data: { status: "PAID" } });
          }
        }
      }
      return { acknowledged: true, processed: true, duplicate: false };
    });
  } catch (error) {
    if (error?.code === "P2002") return { acknowledged: true, processed: true, duplicate: true };
    throw error;
  }
}

export async function listPayments(query = {}) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const pageSize = query.pageSize === undefined ? 20 : Number(query.pageSize);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new HttpError(400, "INVALID_INPUT", "Nomor halaman atau ukuran halaman tidak valid.");
  const status = query.status;
  if (status !== undefined && (typeof status !== "string" || !paymentStatuses.has(status))) throw new HttpError(400, "INVALID_INPUT", "Filter status pembayaran tidak valid.");
  const where = status ? { status } : {};
  const [items, total] = await Promise.all([
    prisma.payment.findMany({ where, skip: (page - 1) * pageSize, take: pageSize, orderBy: [{ createdAt: "desc" }, { id: "asc" }], include: adminPaymentInclude }),
    prisma.payment.count({ where }),
  ]);
  return { items, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } };
}

export async function getPayment(paymentId) {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId }, include: adminPaymentInclude });
  if (!payment) missing("Pembayaran tidak ditemukan.");
  return payment;
}

export { safeCallbackToken, validateWebhookShape };
