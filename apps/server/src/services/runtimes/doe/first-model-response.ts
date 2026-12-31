import type { DoeConfig, JsonValue } from '@dorkos/doe';
import type { SessionSettingsPort } from '@dorkos/shared/agent-runtime';
import type { ActiveTurn, DoeTurnHostState } from './execute-turn.js';

type Snapshot = ReturnType<NonNullable<SessionSettingsPort['captureRuntimeModel']>>;

/** Keep discovery, the optional credits replacement and the request on one saved choice. */
export function prepareDoeChoice(
  host: DoeTurnHostState,
  id: string,
  turn: ActiveTurn,
  choice: {
    snapshot: Snapshot;
    local: string | undefined;
    saved: string | undefined;
    fresh: boolean;
    temporary: boolean;
    verify: () => void;
  }
) {
  const { snapshot, temporary } = choice;
  let expected = choice.local;
  let durable = choice.saved;
  const changed = () => new Error('Your model changed. Send your message again.');
  const current = () => {
    const record = host.sessions.get(id);
    return host.active.get(id) === turn && !!record && record.session.model === expected;
  };
  function check() {
    turn.controller.signal.throwIfAborted();
    choice.verify();
    if (!choice.fresh && !snapshot?.attempt) return;
    if (!current() || snapshot?.isCurrent?.() === false) throw changed();
  }
  if (snapshot?.model != null && snapshot.model !== durable && snapshot.attempt) throw changed();

  // The settings row owns the choice. Mirror only its winning write in Doe's separate store.
  function mirror(model: string) {
    if (!host.sessions.update(id, { model })) throw changed();
    host.settingsRevision.set(id, (host.settingsRevision.get(id) ?? 0) + 1);
    expected = model;
    durable = model;
    check();
  }

  async function remember(model: string) {
    if (temporary) return;
    check();
    if (snapshot) {
      if (!snapshot.replaceIfCurrent(model)) throw changed();
      return mirror(model);
    }
    // A suggestion cannot create a binding or write through a recovery alias.
    if (host.settingsPort?.captureRuntimeModel) return;
    await host.runtime.updateSession(id, { model });
    expected = model;
    durable = model;
    check();
  }

  function forModel(
    selected: string,
    resolved: string,
    discovered?: { inference: JsonValue; replacement?: string; announce: () => void }
  ): DoeConfig['beforeModelRequest'] {
    const attempt = temporary ? undefined : snapshot?.attempt;
    let establish: (() => void) | undefined;
    let complete = false;
    return (request) => {
      // The payer still has to own each retry, even without a pending model choice.
      if (complete || !attempt || !snapshot) {
        choice.verify();
        return;
      }
      check();
      // Credentials and protocol setup can yield to a newer selection. Only the
      // first guarded handoff may narrow the picker to the discovered format.
      const replacement = discovered?.replacement;
      // Credits resolve variants to a catalog id. A named profile may instead force
      // its own model, in which case this request cannot prove the saved choice.
      const intended = replacement ?? durable;
      if (intended !== undefined && selected !== intended) return;
      establish ??= attempt(replacement);
      if (!establish) throw changed();
      if (discovered) {
        // The choice is durable now. A local store failure must not hide its
        // notice, and a retry can repair the copy from the same guarded row.
        discovered.announce();
        if (replacement !== undefined || (snapshot.model === selected && expected !== selected))
          mirror(selected);
        host.sessions.setInference(id, discovered.inference);
        check();
        discovered = undefined;
      }
      if (request.scope !== 'main' || request.purpose !== 'run' || request.modelId !== resolved)
        return;
      const answered = establish;
      return () => {
        if (turn.controller.signal.aborted || !current() || snapshot?.isCurrent?.() === false)
          return;
        try {
          choice.verify();
        } catch {
          // A removed or rotated profile cannot claim this reply. Its usage is already durable.
          return;
        }
        answered();
        complete = true;
      };
    };
  }
  return { check, remember, forModel };
}
