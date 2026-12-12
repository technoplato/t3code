// Keydown handlers read this on every key, so a mount count replaces a document query.
let mountedModelPickers = 0;
const listeners = new Set<() => void>();
const closeHandlers = new Set<() => void>();

function setMountedModelPickers(next: number) {
  const wasOpen = mountedModelPickers > 0;
  mountedModelPickers = next;
  if (wasOpen === mountedModelPickers > 0) return;
  for (const listener of listeners) listener();
}

export function registerModelPickerContent(onClose?: () => void): () => void {
  if (onClose) closeHandlers.add(onClose);
  setMountedModelPickers(mountedModelPickers + 1);
  return () => {
    if (onClose) closeHandlers.delete(onClose);
    setMountedModelPickers(mountedModelPickers - 1);
  };
}

export function closeOpenModelPickers(): void {
  for (const close of closeHandlers) close();
}

export function isModelPickerOpen(): boolean {
  return mountedModelPickers > 0;
}

export function subscribeToModelPickerVisibility(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
