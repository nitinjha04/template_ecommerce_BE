"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.logEmailStartup = exports.getEmailTransport = void 0;
const env_1 = require("./env");
/**
 * Prefer SMTP (Nodemailer) on AWS / any host that allows outbound 587/465.
 * Brevo HTTPS remains an optional fallback when EMAIL_TRANSPORT=brevo
 * or SMTP is not configured.
 */
const getEmailTransport = () => {
    const prefer = process.env.EMAIL_TRANSPORT?.trim().toLowerCase();
    if (prefer === 'smtp' && (0, env_1.isSmtpConfigured)())
        return 'smtp';
    if (prefer === 'brevo' && (0, env_1.isBrevoConfigured)())
        return 'brevo';
    if ((0, env_1.isSmtpConfigured)())
        return 'smtp';
    if ((0, env_1.isBrevoConfigured)())
        return 'brevo';
    return 'none';
};
exports.getEmailTransport = getEmailTransport;
const logEmailStartup = () => {
    const transport = (0, exports.getEmailTransport)();
    console.log(`[email] Startup: transport=${transport}, enabled=${env_1.env.emailEnabled}, smtp=${(0, env_1.isSmtpConfigured)()}, brevo=${(0, env_1.isBrevoConfigured)()}`);
};
exports.logEmailStartup = logEmailStartup;
