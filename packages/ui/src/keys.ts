export const isApple = (): boolean => /mac|iphone|ipad/i.test(navigator.platform);

/** Command on Apple systems, Control elsewhere. Both are accepted, labels show the usual one. */
export const hasMod = (event: KeyboardEvent): boolean =>
  (event.metaKey || event.ctrlKey) && !event.altKey;

export const keyLabel = (key: string): string => (isApple() ? `⌘${key}` : `Ctrl+${key}`);

/** Undo and redo keys. Ctrl+Y is redo everywhere but on Apple systems, where it pastes the kill ring. */
export function historyKey(event: KeyboardEvent): 'undo' | 'redo' | null {
  if (!hasMod(event)) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  return key === 'y' && !isApple() ? 'redo' : null;
}
