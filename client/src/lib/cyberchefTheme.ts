const CYBERCHEF_THEME_INIT_KEY = 'anvil.cyberchef.themeInit';
const CYBERCHEF_OPTIONS_KEY = 'options';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function getBrowserStorage(): StorageLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function ensureCyberChefDarkTheme(storage?: StorageLike | null): boolean {
  const target = storage ?? getBrowserStorage();
  if (!target) {
    return false;
  }

  try {
    if (target.getItem(CYBERCHEF_THEME_INIT_KEY) === '1') {
      return false;
    }

    let options: Record<string, unknown> = {};
    const rawOptions = target.getItem(CYBERCHEF_OPTIONS_KEY);
    if (rawOptions) {
      try {
        const parsed = JSON.parse(rawOptions) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          options = parsed as Record<string, unknown>;
        }
      } catch {
        options = {};
      }
    }

    if (typeof options.theme !== 'string' || options.theme === 'classic') {
      options.theme = 'dark';
      target.setItem(CYBERCHEF_OPTIONS_KEY, JSON.stringify(options));
    }

    target.setItem(CYBERCHEF_THEME_INIT_KEY, '1');
    return true;
  } catch {
    return false;
  }
}
