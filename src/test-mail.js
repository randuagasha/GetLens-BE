import "dotenv/config";
import transporter from "./config/mailer.js";

async function testMail() {
  try {
    await transporter.verify();

    console.log("SMTP connection successful!");

    const info = await transporter.sendMail({
      from: process.env.EMAIL_FROM,
      to: process.env.SMTP_USER,
      subject: "GetLens - Test Email",
      text: "Email percobaan dari GetLens berhasil dikirim!",
      html: `
        <h2>GetLens</h2>
        <p>Email percobaan berhasil dikirim.</p>
        <p>Gmail SMTP + Nodemailer sudah berjalan.</p>
      `,
    });

    console.log("Email berhasil dikirim!");
    console.log("Message ID:", info.messageId);

  } catch (error) {
    console.error("Email test gagal:", error);
  } finally {
    transporter.close();
  }
}

testMail();