import { div } from '../../ui/dom';

/**
 * A notice that stays while something runs - an upload's progress - and
 * then says how it ended. TopMenu.note is the other kind, for commands that
 * are finished the moment they are chosen.
 */
export interface StatusToast {
  set(text: string): void;
  /** Take the notice away without a word (what it announced is over and needs no ending). */
  clear(): void;
  /** How it ended; `ms` for one that says more than that it did. */
  done(text: string, ms?: number): void;
  /**
   * How it went wrong. Given a button (Sign in again), the notice carries
   * it and stays long enough to be used, with a way to dismiss it sooner.
   */
  fail(text: string, button?: HTMLButtonElement, ms?: number): void;
}

/** How long a failure stays: long enough to be read, and to act on. */
export const FAIL_MS = 9000;
/** With a button in it, long enough to reach for the button too. */
const ACTION_MS = 30000;

export function statusToast(text: string): StatusToast {
  const el = div('sculpt-toast file-menu__note file-menu__progress');
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.dataset.state = 'running';
  el.textContent = text;
  document.body.appendChild(el);
  const finish = (message: string, state: 'done' | 'failed', ms: number): void => {
    el.textContent = message;
    el.dataset.state = state;
    window.setTimeout(() => el.remove(), ms);
  };
  return {
    set: (t) => {
      el.textContent = t;
    },
    clear: () => el.remove(),
    done: (t, ms) => finish(t, 'done', ms ?? 2400),
    fail: (t, button, ms) => {
      if (!button) {
        finish(t, 'failed', FAIL_MS);
        return;
      }
      finish(t, 'failed', ms ?? ACTION_MS);
      // The words in a span of their own, so the notice still reads as one
      // line of text beside its buttons.
      const words = document.createElement('span');
      words.className = 'file-menu__words';
      words.textContent = t;
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'sculpt-toast__btn file-menu__dismiss';
      close.setAttribute('aria-label', 'Dismiss');
      close.textContent = '×';
      close.addEventListener('click', () => el.remove());
      button.classList.add('sculpt-toast__btn');
      el.replaceChildren(words, button, close);
    },
  };
}

/** A notice on its own, for an outcome with no progress before it. */
export function failNotice(text: string, button?: HTMLButtonElement, ms?: number): void {
  statusToast('').fail(text, button, ms);
}
