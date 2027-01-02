/** Server-owned effects of answering an approval, independent of its button label. */

/** A classified effect; an unrecognized effect must be confirmed. */
export interface ApprovalDecisionEffect {
  kind: string;
  items?: readonly ApprovalDecisionEffect[];
}

/** Only known lowering actions and inputs fed back to a model are free. */
export function grantsPower(decision: ApprovalDecisionEffect): boolean {
  switch (decision.kind) {
    case 'deny':
    case 'reject':
    case 'revoke':
    case 'dismiss':
    case 'lower':
    case 'model-input':
    case 'plain-choice':
    case 'runtime-tool-once':
    case 'mcp-form-input':
      return false;
    case 'batch':
      return !decision.items?.length || decision.items.some(grantsPower);
    default:
      return true;
  }
}

/** What a yes from the network is told. */
export const APPROVAL_YES_NOT_FROM_NETWORK = 'Answer at your computer or over Remote Access.';
