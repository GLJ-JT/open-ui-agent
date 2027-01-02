// Site actions registered with the runtime. Read-only; repair needs
// human approval in the chat interface, never from a peer call.
import { submit_for_review, get_standard } from './runtime.js';
export const actions = [
  { name: 'submit_for_review', effect: 'read', handler: submit_for_review },
  { name: 'get_standard', effect: 'read', handler: get_standard },
];
