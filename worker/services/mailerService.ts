const createMailerService = ({ apiKey, fromEmail }: { apiKey?: string; fromEmail?: string }) => {
  const smtpEnabled = !!apiKey;

  const sendMail = async ({
    to,
    subject,
    text,
    html
  }: {
    to: string;
    subject: string;
    text: string;
    html: string;
  }) => {
    if (!smtpEnabled || !apiKey || !fromEmail) {
      throw new Error("email_not_configured");
    }

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        from: fromEmail,
        to,
        subject,
        text,
        html
      })
    });

    if (!response.ok) {
      throw new Error(`email_send_failed:${response.status}`);
    }
  };

  return { smtpEnabled, sendMail };
};

export { createMailerService };
