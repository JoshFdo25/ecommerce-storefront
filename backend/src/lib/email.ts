import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { Resend } from 'resend';

let etherealTransporter: Transporter | null = null;
let resendClient: Resend | null = null;
let resendClientApiKey: string | null = null;

const PLACEHOLDER_RESEND_KEYS = new Set([
    're_123456789',
    're_your_resend_api_key',
    're_...',
]);

const EMAIL_FROM_REGEX = /^(?:[^<>]+<\s*([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)\s*>|([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+))$/;

export class EmailDeliveryError extends Error {
    constructor(message: string, public readonly cause?: unknown) {
        super(message);
        this.name = 'EmailDeliveryError';
    }
}

function getValidatedProductionEmailConfig(): { apiKey: string; from: string } {
    const apiKey = process.env.RESEND_API_KEY?.trim() || '';
    const from = process.env.EMAIL_FROM?.trim() || '';

    if (!apiKey || PLACEHOLDER_RESEND_KEYS.has(apiKey)) {
        throw new Error('FATAL: RESEND_API_KEY must be set to a valid Resend API key in production');
    }
    if (!from) {
        throw new Error('FATAL: EMAIL_FROM must be set to a verified sender address (e.g. "Acme Store <noreply@yourdomain.com>") in production');
    }

    const match = from.match(EMAIL_FROM_REGEX);
    const extractedAddress = (match?.[1] || match?.[2] || '').toLowerCase();
    if (!extractedAddress) {
        throw new Error('FATAL: EMAIL_FROM must be a valid email address or "Display Name <email@domain.com>" format in production');
    }
    if (/(?:^|\.)resend\.dev$/i.test(extractedAddress.split('@')[1] || '')) {
        throw new Error('FATAL: EMAIL_FROM cannot use the Resend sandbox domain (resend.dev) in production');
    }
    if (extractedAddress.endsWith('@yourdomain.com')) {
        throw new Error('FATAL: EMAIL_FROM is still set to the example placeholder domain (yourdomain.com)');
    }

    return { apiKey, from };
}

/**
 * Startup validation guard ensuring production email credentials and a verified
 * sender address are configured before the API accepts traffic.
 */
export function assertEmailConfig(): void {
    if (process.env.NODE_ENV === 'production') {
        getValidatedProductionEmailConfig();
    }
}

function getResendClient(): { client: Resend; from: string } {
    const { apiKey, from } = getValidatedProductionEmailConfig();
    if (!resendClient || resendClientApiKey !== apiKey) {
        resendClient = new Resend(apiKey);
        resendClientApiKey = apiKey;
    }
    return { client: resendClient, from };
}

const getEtherealTransporter = async () => {
    if (etherealTransporter) return etherealTransporter;

    // Generate a test account dynamically for local development
    const testAccount = await nodemailer.createTestAccount();


    etherealTransporter = nodemailer.createTransport({
        host: 'smtp.ethereal.email',
        port: 587,
        secure: false, // true for 465, false for other ports
        auth: {
            user: testAccount.user,
            pass: testAccount.pass,
        },
    });

    console.log(`[Email] Created Ethereal test account: ${testAccount.user}`);
    return etherealTransporter;
};

export interface SendEmailOptions {
    to: string;
    subject: string;
    html: string;
}

                export const sendEmail = async ({ to, subject, html }: SendEmailOptions): Promise<{ messageId: string }> => {
                    if (process.env.NODE_ENV === 'production') {
                        try {
                            const { client, from } = getResendClient();
                            const { data, error } = await client.emails.send({
                                from,
                                to,
                                subject,
                            html,
                        });

                        if (error) {
                            console.error('[Email] Resend rejected email delivery:', { to, subject, error });
                            throw new EmailDeliveryError(
                                error.message || 'Email provider rejected the message',
                                error
                            );
                        }

                        if (!data?.id) {
                            console.error('[Email] Resend returned no message ID:', { to, subject });
                            throw new EmailDeliveryError('Email provider did not confirm delivery');
                        }

                        console.log(`[Email] Sent production email to ${to} (id=${data.id}) via Resend.`);
                        return { messageId: data.id };
                    } catch (error) {
                        if (error instanceof EmailDeliveryError) {
                            throw error;
                        }
                        console.error('[Email] Production email delivery error:', { to, subject, error });
                        throw new EmailDeliveryError('Failed to send production email', error);
                    }
                }

    try {
                    const transporter = await getEtherealTransporter();
                    const info = await transporter.sendMail({
                        from: process.env.EMAIL_FROM?.trim() || '"Acme Store Dev" <dev@acmestore.local>',
                        to,
                        subject,
                        html,
                    });

                    console.log(`[Email] Sent dev email to ${to}. MessageId: ${info.messageId}`);
                    console.log(`[Email] Preview URL: ${nodemailer.getTestMessageUrl(info)}`);
                    return { messageId: info.messageId };
                } catch(error) {
                    // Reset cached dev transporter so transient Ethereal connection drops recover automatically
                    etherealTransporter = null;
                    console.error('[Email] Development email delivery error:', { to, subject, error });
                    throw new EmailDeliveryError('Failed to send development email', error);
                }
            };
