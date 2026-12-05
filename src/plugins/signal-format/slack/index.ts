// slack (issue #3294 part 6): a bundled Signal format. Slack's Events API, `x-slack-signature`.
import { signalFormatPlugin } from '../define.ts';

export default signalFormatPlugin('slack', 'Slack mentions and direct messages (Events API)');
