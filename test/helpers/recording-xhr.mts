import assert from 'node:assert/strict';
import type { DOMWindow } from 'jsdom';

/** One request the page sent, which the test answers by hand. */
export interface RecordedRequest {
  method: string;
  url: string;
  /** Completes the request with a status and body. */
  respond: (status: number, body: unknown) => void;
  /** Fails the request as a dropped connection does. */
  fail: () => void;
  /** Cancels the request, as the browser does when the visitor stops loading. */
  abort: () => void;
}

/**
 * Replaces the window's XMLHttpRequest and returns the list of sent requests.
 * String bodies are sent as is; anything else is serialized to JSON.
 */
export function installXhr(window: DOMWindow): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  /** Request that waits for the test to answer it. */
  class RecordingXhr {
    status = 0;
    response = '';
    responseText = '';
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    #method = '';
    #url = '';

    /** Remembers the request line. */
    open(method: string, url: string): void {
      this.#method = method;
      this.#url = url;
    }

    /** Hands the request to the test. */
    send(): void {
      requests.push({
        method: this.#method,
        url: this.#url,
        respond: (status, body) => {
          this.status = status;
          this.response = JSON.stringify(body);
          if (typeof body === 'string') this.response = body;
          this.responseText = this.response;
          assert.ok(this.onload, 'the page handles the response');
          this.onload();
        },
        fail: () => {
          assert.ok(this.onerror, 'the page handles a network error');
          this.onerror();
        },
        abort: () => {
          this.onabort?.();
        },
      });
    }
  }
  Object.assign(window, { XMLHttpRequest: RecordingXhr });
  return requests;
}
