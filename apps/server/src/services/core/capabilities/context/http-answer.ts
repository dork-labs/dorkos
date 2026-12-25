/**
 * What a handler may say about its own HTTP answer, beside the result it returns: for a
 * capability that declares `http.successes`, which of those statuses this call answers with, and for one that declares
 * `http.retryAfter`, how long a refused caller should wait.
 *
 * The HTTP dispatcher mints one per call (`routes/capability-dispatch.ts`) and reads the choice
 * back when the handler is done. The handler can only pick what its surface declared: anything
 * else throws, so a status the declaration does not name never leaves the server. MCP and
 * in-process calls carry none, so a handler asks through `context.httpAnswer?.`.
 *
 * A look-alike built by hand is dropped: the registry opens only one this module minted.
 *
 * @module services/core/capabilities/context/http-answer
 */
import type { HttpSuccessStatus, HttpSurface } from '@dorkos/shared/capabilities';

/** The handler's side of one answer. */
export interface HttpAnswerChoice {
  /**
   * Answer this call, if it succeeds, with one of the surface's declared `successes`. `/invoke`
   * still answers `200`.
   *
   * @throws When the surface does not declare the status.
   */
  readonly status: (status: HttpSuccessStatus) => void;
  /**
   * Say, before refusing, how long the caller should wait: the `Retry-After` its refusal carries,
   * on both doors, in whole seconds rounded up. A call that then succeeds carries none.
   *
   * @throws When the surface does not declare `retryAfter`.
   */
  readonly retryAfter: (waitMs: number) => void;
}

declare module '../registry.js' {
  interface CapabilityInvocationContext {
    /** The answer one call may shape, minted only by {@link mintHttpAnswer}. */
    httpAnswerPass?: HttpAnswerPass;
  }
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: how this call's HTTP answer may differ from the
     * declared one. Present only on the HTTP doors of a capability that declares a choice.
     */
    readonly httpAnswer?: HttpAnswerChoice;
  }
}

/** A minted answer choice: only this module constructs one. */
class HttpAnswerPassMarker {
  /** What the handler gets. */
  readonly choice: HttpAnswerChoice;
  /** Set once the registry accepted the call's input and handed the choice on. */
  reached = false;
  #status: HttpSuccessStatus | undefined;
  #retryAfter: number | undefined;

  constructor(http: HttpSurface) {
    this.choice = Object.freeze({
      status: (status: HttpSuccessStatus) => {
        if (!http.successes?.includes(status)) {
          throw new Error(`Status ${status} is not one this capability declares.`);
        }
        this.#status = status;
      },
      retryAfter: (waitMs: number) => {
        if (!http.retryAfter) throw new Error('This capability declares no Retry-After.');
        this.#retryAfter = Math.max(0, Math.ceil(waitMs / 1000));
      },
    });
  }

  /** The status the handler picked, or `undefined` for the declared one. */
  get status(): HttpSuccessStatus | undefined {
    return this.#status;
  }

  /** The seconds a refusal asks the caller to wait, or `undefined` for none. */
  get retryAfter(): number | undefined {
    return this.#retryAfter;
  }
}

/** One call's answer choice, minted by {@link mintHttpAnswer}. */
export type HttpAnswerPass = HttpAnswerPassMarker;

/**
 * Mint the choice for one call, or `undefined` for a surface that declares nothing about its
 * answer. One that declares only headers gets it too, so the door knows the input was accepted.
 *
 * @param http - The capability's HTTP surface, if it has one.
 */
export function mintHttpAnswer(http: HttpSurface | undefined): HttpAnswerPass | undefined {
  return http?.successes || http?.answerHeaders || http?.retryAfter
    ? new HttpAnswerPassMarker(http)
    : undefined;
}

/**
 * The answer choice's half of the handler context: the choice inside a genuine pass, and
 * nothing for anything else.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function httpAnswerContext(supplied: { readonly httpAnswerPass?: unknown }): {
  readonly httpAnswer?: HttpAnswerChoice;
} {
  const pass = supplied.httpAnswerPass;
  if (!(pass instanceof HttpAnswerPassMarker)) return {};
  pass.reached = true;
  return { httpAnswer: pass.choice };
}
