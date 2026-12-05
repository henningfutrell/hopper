// sentry (issue #3294 part 6): a bundled Signal format. Sentry's integration webhooks, `sentry-hook-signature`.
import { signalFormatPlugin } from '../define.ts';

export default signalFormatPlugin('sentry', 'Sentry alerts: issues, event alerts and metric alerts');
