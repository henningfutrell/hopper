// pagerduty (issue #3294 part 6): a bundled Signal format. PagerDuty's V3 webhooks, `x-pagerduty-signature`.
import { signalFormatPlugin } from '../define.ts';

export default signalFormatPlugin('pagerduty', 'PagerDuty incidents that are triggered, reopened or escalated');
