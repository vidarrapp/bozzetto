import { onApple } from './platform';

/**
 * Ctrl and the left button on a Mac, as Firefox sends them. It calls the
 * press the right button's (`button` 2) while `buttons` says the left one is
 * down (1), takes that for a second button joining the first, and sends a
 * pointermove where the pointerdown should be (its bug 1504210, open since
 * 2018; Safari and Chrome send a pointerdown with button 0). So no Ctrl
 * gesture ever began there. Here that move becomes the pointerdown the other
 * browsers send, before anything else on the page hears it: installed at
 * boot, ahead of every other listener on the window.
 *
 * Firefox gives no pointer capture either to a pointer it never sent down,
 * so until the release the press's moves, and the release, go to where it
 * began, as a capture there would have them.
 *
 * A true right press has `buttons` 2 and its own pointerdown, with Ctrl or
 * without, and is not touched. Only a Mac's Firefox sends the other, so
 * nothing is installed off Apple's.
 */
export function installCtrlPress(): void {
  if (!onApple()) return;
  /** `buttons` as each pointer's last event said it. */
  const last = new Map<number, number>();
  /** The press made here that has not ended yet. */
  let press: { id: number; target: EventTarget } | null = null;

  const send = (type: string, target: EventTarget, e: PointerEvent, button: number, buttons: number): void => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: type !== 'pointercancel',
        composed: true,
        view: window,
        detail: e.detail,
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        isPrimary: e.isPrimary,
        button,
        buttons,
        clientX: e.clientX,
        clientY: e.clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        width: e.width,
        height: e.height,
        pressure: buttons ? e.pressure : 0,
        tangentialPressure: e.tangentialPressure,
        tiltX: e.tiltX,
        tiltY: e.tiltY,
        twist: e.twist,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        metaKey: e.metaKey,
      }),
    );
  };

  /** An event of the press that came somewhere else, given to where the press began. */
  const bringBack = (e: PointerEvent): void => {
    if (press?.id !== e.pointerId || e.target === press.target || !(press.target as Node).isConnected) return;
    e.stopImmediatePropagation();
    send(e.type, press.target, e, e.button, e.buttons);
  };

  window.addEventListener(
    'pointermove',
    (e) => {
      const was = last.get(e.pointerId) ?? 0;
      last.set(e.pointerId, e.buttons);
      // The right button let go while the left is held says 2 and 1 as well, but was down before it.
      const begins = e.button === 2 && e.buttons === 1 && e.ctrlKey && (was & 2) === 0;
      // The release never came: Firefox opens its own menu on Ctrl + Shift, whatever the page says, and that takes it.
      if (press?.id === e.pointerId && (begins || (e.buttons & 1) === 0)) {
        const { target } = press;
        press = null;
        send('pointercancel', target, e, 0, 0);
      }
      if (!begins || !e.target) return bringBack(e);
      e.stopImmediatePropagation();
      press = { id: e.pointerId, target: e.target };
      send('pointerdown', e.target, e, 0, 1);
    },
    true,
  );
  for (const type of ['pointerdown', 'pointerup', 'pointercancel'] as const) {
    window.addEventListener(
      type,
      (e) => {
        last.set(e.pointerId, e.buttons);
        if (type === 'pointerdown' || press?.id !== e.pointerId) return;
        bringBack(e);
        press = null;
      },
      true,
    );
  }
}
