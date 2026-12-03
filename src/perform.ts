import { PURE, type HandlerMap } from './darkcore/browser.js';

/**
 * A typed effect value. `tag` selects the handler in the current handler map;
 * `decode` turns the handler's raw answer into `A`, so performing the effect
 * returns the decoder's return type. `P` is the payload type.
 */
export interface EffectRef<A, P = unknown> {
  readonly tag: string;
  readonly decode: (raw: unknown) => A;
  /** Type-only marker for the payload type; never set at runtime. */
  readonly __payload?: (payload: P) => void;
}

/** Payload arguments for a typed effect: optional when `P` admits undefined. */
export type EffectPayloadArgs<P> = undefined extends P ? [payload?: P] : [payload: P];

/**
 * Define a typed effect. The decoder runs at the dynamic handler boundary and
 * its return type becomes the type of every `performer.perform(effect, ...)`.
 *
 * @example
 * const lookupUser = defineEffect<User, { id: number }>('lookup_user', decodeUser);
 * const user: User = performer.perform(lookupUser, { id: 7 });
 */
export function defineEffect<A, P = unknown>(tag: string, decode: (raw: unknown) => A): EffectRef<A, P> {
  if (typeof decode !== 'function') {
    throw new Error('defineEffect requires a decoder');
  }
  return Object.freeze({ tag: String(tag), decode });
}

/** Dispatch effects from tasks and recovery callbacks to the current handler map. */
export class Perform {
  private readonly handlers: HandlerMap;

  constructor(handlers: HandlerMap) {
    this.handlers = handlers;
  }

  /** Perform a typed effect; the result has the effect decoder's return type. */
  perform<A, P>(effect: EffectRef<A, P>, ...args: EffectPayloadArgs<P>): A {
    if (typeof effect !== 'object' || effect === null || typeof effect.decode !== 'function') {
      throw new TypeError('perform requires an effect from defineEffect');
    }
    const { tag } = effect;
    if (tag === PURE) {
      throw new Error(':pure is reserved (closed effect)');
    }

    const handler = this.handlers[tag];
    if (!handler) {
      throw new Error(`no handler for effect: ${tag}`);
    }
    const [payload = null] = args;
    return effect.decode(handler(payload));
  }
}
