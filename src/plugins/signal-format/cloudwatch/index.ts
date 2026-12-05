// cloudwatch (issue #3294 part 6): a bundled Signal format. CloudWatch alarms through EventBridge, the secret as is in `x-hopper-token`.
import { signalFormatPlugin } from '../define.ts';

export default signalFormatPlugin('cloudwatch', 'CloudWatch alarms through an EventBridge API destination');
