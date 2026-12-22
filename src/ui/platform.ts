/** Whether this is one of Apple's: a Mac, or an iPad or iPhone, whose keyboards print Option where others print Alt. */
export function onApple(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? '');
}
