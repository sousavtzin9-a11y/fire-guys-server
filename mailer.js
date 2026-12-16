// Envio de e-mail (recuperação de senha). Provedores: Brevo ou Resend. Sem provedor, NÃO finge que enviou.
async function sendMail({ to, subject, text }, env = process.env) {
  const from = env.MAIL_FROM;
  try {
    if (env.BREVO_API_KEY && from) {
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST', headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sender: { email: from, name: 'Fire Guys' }, to: [{ email: to }], subject, textContent: text }),
      });
      return { ok: r.ok, provider: 'brevo' };
    }
    if (env.RESEND_API_KEY && from) {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: 'Fire Guys <' + from + '>', to: [to], subject, text }),
      });
      return { ok: r.ok, provider: 'resend' };
    }
  } catch (e) { return { ok: false, provider: 'erro', err: e.message }; }
  return { ok: false, provider: 'nenhum' };
}
module.exports = { sendMail };
