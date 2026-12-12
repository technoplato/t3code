export function supportsMultipleWindows(): boolean {
  return false;
}

export async function openNewWindow(_url?: string): Promise<void> {}

export async function openThreadInNewWindow(_ref: {
  readonly environmentId: string;
  readonly threadId: string;
}): Promise<void> {}

export async function clearSceneSplashScreens(): Promise<void> {}
