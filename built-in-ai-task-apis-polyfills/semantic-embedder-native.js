/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The SemanticEmbedder polyfill's native backend: embeds with the host app's
 * own on-device model.
 *
 * This is what lets a browser without a Blink implementation of the
 * SemanticEmbedder API, such as Chrome for iOS on WebKit, run Chrome's own
 * EmbeddingGemma, so that its vectors share Chrome's embedding space. It uses
 * the bridge of the Prompt API polyfill's native backend, which the host
 * announces with:
 *
 *   window.NATIVE_CONFIG = { bridge: '__builtInAINativeBridge' };
 *
 * The host answers these messages, each with an `id`, with the same events as
 * the Prompt API's: `progress` (`loaded`, from 0 to 1), then one `result`
 * (`value`) or `error` (`name`, `message`).
 *
 *   embedder.availability {embeddingSpace} -> 'available' | 'downloadable' |
 *                                             'unavailable'
 *   embedder.create {embeddingSpace}       -> true, once the model is loaded
 *   embedder.embed {inputs, taskType}      -> one array of numbers per input
 *   embedder.cancel {target}               -> cancels the embed `target`
 *
 * It stands in for the embedder worker: it takes and posts the worker's
 * messages, so the polyfill works the same with either.
 */

import { MAX_INPUT_TOKENS } from './semantic-embedder-constants.js';

const DEFAULT_BRIDGE = '__builtInAINativeBridge';

/**
 * The host's bridge, if the page has one.
 * @returns {{send: Function, listen: Function}|null}
 */
function getTransport() {
  const config = globalThis.NATIVE_CONFIG;
  if (!config) {
    return null;
  }
  const transport = globalThis[config.bridge || DEFAULT_BRIDGE];
  if (
    !transport ||
    typeof transport.send !== 'function' ||
    typeof transport.listen !== 'function'
  ) {
    return null;
  }
  return transport;
}

/** Whether the host provides on-device embeddings through a native bridge. */
export function hasNativeBackend() {
  return getTransport() !== null;
}

/** Sends commands over the bridge and routes their events back. */
class NativeClient {
  #transport;
  #pending = new Map();

  constructor(transport) {
    this.#transport = transport;
    // The bridge hands every event to every listener; the ids tell them apart.
    transport.listen((event) => this.#dispatch(event));
  }

  /**
   * Sends `cmd` and resolves with its result.
   * @returns {{id: string, promise: Promise<any>}}
   */
  call(cmd, payload = {}, onProgress = null) {
    const id = crypto.randomUUID();
    const promise = new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, onProgress });
    });
    this.#transport.send({ ...payload, id, cmd });
    return { id, promise };
  }

  #dispatch(event) {
    const pending = this.#pending.get(event?.id);
    if (!pending) {
      return;
    }
    switch (event.type) {
      case 'progress':
        pending.onProgress?.(event.loaded);
        break;
      case 'result':
        this.#pending.delete(event.id);
        pending.resolve(event.value);
        break;
      case 'error':
        this.#pending.delete(event.id);
        pending.reject(new DOMException(event.message, event.name));
        break;
    }
  }
}

let client = null;

function getClient() {
  client ??= new NativeClient(getTransport());
  return client;
}

/**
 * A stand-in for the embedder worker that hands its work to the host.
 *
 * It speaks the worker's protocol: `availability` actions, then `init`,
 * `embed`, and `abort-embed` messages, answered with `response`, `progress`,
 * `ready`, `embed-response`, and the error messages.
 */
export class NativeEmbedderWorker extends EventTarget {
  onmessage = null;
  onerror = null;
  #terminated = false;
  // The space `create()` was given, which the polyfill has already checked.
  #embedderSpace = null;
  // Bridge ids of the running embed requests, by the polyfill's request id.
  #requests = new Map();

  postMessage(msg) {
    if (this.#terminated) {
      return;
    }
    if (msg.action === 'availability') {
      this.#availability(msg.payload ?? {});
    } else if (msg.type === 'init') {
      this.#init(msg);
    } else if (msg.type === 'embed') {
      this.#embed(msg);
    } else if (msg.type === 'abort-embed') {
      const target = this.#requests.get(msg.requestId);
      if (target) {
        getClient()
          .call('embedder.cancel', { target })
          .promise.catch(() => {});
      }
    }
  }

  terminate() {
    this.#terminated = true;
    this.#requests.clear();
  }

  #post(data) {
    // Asynchronously, as a worker's messages arrive.
    queueMicrotask(() => {
      if (this.#terminated) {
        return;
      }
      const event = new MessageEvent('message', { data });
      this.onmessage?.(event);
      this.dispatchEvent(event);
    });
  }

  // The polyfill requires `embeddingSpace` before it posts either message, so
  // the host always hears the space the page asked for.
  async #availability({ embeddingSpace }) {
    try {
      const result = await getClient().call('embedder.availability', {
        embeddingSpace,
      }).promise;
      this.#post({ type: 'response', result });
    } catch (error) {
      this.#post({ type: 'error', error: error.message });
    }
  }

  async #init({ embeddingSpace, hasMonitor }) {
    this.#embedderSpace = embeddingSpace;
    try {
      await getClient().call(
        'embedder.create',
        { embeddingSpace },
        hasMonitor
          ? (loaded) => this.#post({ type: 'progress', loaded })
          : null,
      ).promise;
      this.#post({ type: 'ready' });
    } catch (error) {
      this.#post({
        type: 'init-error',
        error: error.message,
        name: error.name || 'Error',
      });
    }
  }

  async #embed({ requestId, inputs, options = {} }) {
    const { id, promise } = getClient().call('embedder.embed', {
      inputs,
      ...(options.taskType ? { taskType: options.taskType } : {}),
    });
    this.#requests.set(requestId, id);
    try {
      const vectors = await promise;
      this.#post({
        type: 'embed-response',
        requestId,
        result: {
          embeddings: vectors.map((values) => ({
            values: Float32Array.from(values),
          })),
          metadata: {
            embeddingSpace: this.#embedderSpace,
            maxInputTokens: MAX_INPUT_TOKENS,
          },
        },
      });
    } catch (error) {
      this.#post({
        type: 'embed-error',
        requestId,
        error: error.message,
        name: error.name || 'Error',
      });
    } finally {
      this.#requests.delete(requestId);
    }
  }
}
