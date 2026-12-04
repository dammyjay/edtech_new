const Brevo = require("@getbrevo/brevo");
const { getCompanyInfo } = require("./companyInfo");
const { logEmailSent } = require("./emailLogger");

const apiInstance = new Brevo.TransactionalEmailsApi();

apiInstance.setApiKey(
  Brevo.TransactionalEmailsApiApiKeys.apiKey,
  process.env.BREVO_API_KEY,
);

async function sendEmailWithAttachment(
  to,
  subject,
  htmlContent,
  filename,
  pdfBuffer,
  bcc = []
) {
  try {
    const company = await getCompanyInfo();
    const base64 = Buffer.from(pdfBuffer).toString("base64");
    const sendSmtpEmail = {
      sender: {
        email: process.env.BREVO_FROM,
        name: company.company_name || "",
      },

      to: [{ email: to }],

      subject,

      htmlContent,

      attachment: [
        {
          name: filename,
          content: base64,
        },
      ],
    };

    // Brevo's API rejects an empty bcc array outright ("bcc is missing")
    // rather than treating it as "no bcc" — only include the key when
    // there's actually someone to put in it.
    if (bcc && bcc.length > 0) {
      sendSmtpEmail.bcc = bcc.map(email => ({ email }));
    }

    const data = await apiInstance.sendTransacEmail(sendSmtpEmail);

    console.log("✅ Invoice email sent.");

    logEmailSent({ brevoResponse: data, subject, to: [to], bcc: bcc || [] });

    return data;
  } catch (err) {
    console.error("========== BREVO ERROR ==========");

    console.error("Status:", err.response?.status);

    console.error(
      JSON.stringify(
        err.response?.data || err.response?.body || err.message,
        null,
        2
      )
    );

    throw err;
  }
}

// Multi-file variant — attaches an array of {filename, buffer} instead of
// a single file. Additive: existing single-file callers are untouched.
async function sendEmailWithAttachments(to, subject, htmlContent, attachments, bcc = []) {
  try {
    const company = await getCompanyInfo();
    const sendSmtpEmail = {
      sender: {
        email: process.env.BREVO_FROM,
        name: company.company_name || "",
      },

      to: [{ email: to }],

      subject,

      htmlContent,

      attachment: attachments.map((a) => ({
        name: a.filename,
        content: Buffer.from(a.buffer).toString("base64"),
      })),
    };

    if (bcc && bcc.length > 0) {
      sendSmtpEmail.bcc = bcc.map(email => ({ email }));
    }

    const data = await apiInstance.sendTransacEmail(sendSmtpEmail);

    console.log("✅ Multi-attachment email sent.");

    logEmailSent({ brevoResponse: data, subject, to: [to], bcc: bcc || [] });

    return data;
  } catch (err) {
    console.error("========== BREVO ERROR ==========");

    console.error("Status:", err.response?.status);

    console.error(
      JSON.stringify(
        err.response?.data || err.response?.body || err.message,
        null,
        2
      )
    );

    throw err;
  }
}

sendEmailWithAttachment.sendEmailWithAttachments = sendEmailWithAttachments;

module.exports = sendEmailWithAttachment;
