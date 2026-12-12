import "dotenv/config";
import nodemailer from "nodemailer";

const transporter = nodemailer.createTransport({
  // Keep the existing Gmail IP workaround; Node's resolver times out in this environment.
  host: "142.251.12.109",
  port: Number(process.env.SMTP_PORT || 587),
  secure: Number(process.env.SMTP_PORT || 587) === 465,
  tls: {
    servername: process.env.SMTP_HOST || "smtp.gmail.com",
  },

  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },

  connectionTimeout: 30000,
  greetingTimeout: 30000,
  socketTimeout: 30000,
});

export default transporter;
