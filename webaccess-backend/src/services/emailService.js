const nodemailer = require('nodemailer');

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  if (!process.env.SMTP_HOST) {
    console.warn('SMTP not configured — emails will be logged only');
    return null;
  }
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587'),
    secure: process.env.SMTP_PORT === '465',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  return transporter;
}

async function sendEmail({ to, subject, html, text, from }) {
  const t = getTransporter();
  if (!t) {
    console.log(`[EMAIL] To: ${to} | Subject: ${subject}`);
    return { messageId: 'logged-only' };
  }
  try {
    return await t.sendMail({
      from: from || process.env.SMTP_FROM || 'noreply@webaccess.io',
      to,
      subject,
      html,
      text: text || (html ? html.replace(/<[^>]+>/g, '') : ''),
    });
  } catch (err) {
    console.error('Email send failed:', err.message);
    return null;
  }
}

module.exports = { sendEmail };
