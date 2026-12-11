import { EmailController } from './email/email.controller.js';
import { EmailService } from './email/email.service.js';

/** Feature modules (email, commerce, AI, knowledge, widget, automation) register here. */
export const FEATURE_MODULES: any[] = [];
export const FEATURE_CONTROLLERS: any[] = [EmailController];
export const FEATURE_PROVIDERS: any[] = [EmailService];
