import "dotenv/config";
import transporter from "../config/mailer.js";

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

export async function sendVerificationEmail(email, otp) {
  const safeEmail = escapeHtml(email);
  const text = [
    "Verify your GetLens account",
    `Your verification code is ${otp}.`,
    "This code expires in 5 minutes and must not be shared.",
    "If you did not request this registration, you can ignore this email.",
  ].join("\n\n");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;background:#f5f0e8;color:#242424;font-family:Arial,Helvetica,sans-serif">
  <main style="max-width:560px;margin:32px auto;padding:32px 24px;background:#fff;border:2px solid #242424;box-shadow:6px 6px 0 #242424">
    <p style="margin:0 0 24px;font-size:24px;font-weight:700;letter-spacing:-1px">getlens<span style="color:#606c38">.</span></p>
    <p style="margin:0 0 8px;color:#606c38;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase">Verify your email</p>
    <h1 style="margin:0 0 18px;font-size:28px;line-height:1.15">One last step before you get creating.</h1>
    <p style="margin:0 0 22px;color:#555">Enter this six-digit code to verify <strong>${safeEmail}</strong>.</p>
    <div style="padding:18px 12px;background:#f5f0e8;border:2px solid #242424;text-align:center;font-size:34px;font-weight:700;letter-spacing:10px">${otp}</div>
    <p style="margin:22px 0 8px;color:#555">This code expires in <strong>5 minutes</strong>. Never share it with anyone.</p>
    <p style="margin:0;color:#777;font-size:13px">If you did not request a GetLens account, you can ignore this email.</p>
  </main>
</body></html>`;

  const result = await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: "Verify Your GetLens Account",
    text,
    html,
  });
  const addressOf = (recipient) => typeof recipient === "string" ? recipient : recipient?.address || "";
  const accepted = Array.isArray(result.accepted) && result.accepted.some((recipient) => addressOf(recipient).toLowerCase() === email.toLowerCase());
  if (!accepted || result.rejected?.some((recipient) => addressOf(recipient).toLowerCase() === email.toLowerCase())) {
    const error = new Error("Verification email recipient was not accepted");
    error.code = "RECIPIENT_REJECTED";
    throw error;
  }
  return result;
}

export { transporter };
