// dynatrace (issue #3294 part 6): a bundled Signal format. Dynatrace problems, the secret as is in `x-hopper-token`.
import { signalFormatPlugin } from '../define.ts';

export default signalFormatPlugin('dynatrace', 'Dynatrace problems through its custom webhook');
