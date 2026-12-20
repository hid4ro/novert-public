import { useEffect, useReducer } from 'react';

// A trail lists the open screens, base first: ['shelf', 'convert', 'reader'].
// Every screen above the base has its own history entry, which keeps the trail
// up to that screen. The address never changes.
const stateKey = 'screens';

type HistoryHost = Pick<Window, 'history' | 'addEventListener' | 'removeEventListener'>;

function savedTrail(state: unknown): string[] | null {
  const trail = (state as Record<string, unknown> | null)?.[stateKey];
  return Array.isArray(trail) && trail.length > 0 && trail.every(name => typeof name === 'string') ? trail : null;
}

export function createBackStack(host: HistoryHost, restore: (trail: string[]) => void) {
  // A reload keeps the entry's state, so the entries below it are still ours.
  let entry = savedTrail(host.history.state);
  let wanted: string[] = [];
  // Where a history.go() of ours arrives. Nothing else moves until it has.
  let landing: string[] | null = null;

  const settle = () => {
    if (landing || !wanted.length) return;
    let shared = 0;
    while (entry && shared < entry.length && entry[shared] === wanted[shared]) shared++;
    const keep = Math.max(shared, 1);
    if (entry && entry.length > keep && entry.length - keep < host.history.length) {
      landing = entry.slice(0, keep);
      host.history.go(keep - entry.length);
      return;
    }
    if (!entry || entry.length > keep || entry[0] !== wanted[0]) {
      entry = [wanted[0]];
      host.history.replaceState({ ...host.history.state, [stateKey]: entry }, '');
    }
    for (let depth = entry.length + 1; depth <= wanted.length; depth++) {
      host.history.pushState({ [stateKey]: wanted.slice(0, depth) }, '');
    }
    entry = wanted;
  };

  const arrive = (event: PopStateEvent) => {
    const trail = savedTrail(event.state);
    if (landing) {
      entry = trail ?? landing;
      landing = null;
      settle();
    } else if (trail) {
      entry = wanted = trail;
      restore(trail);
    }
  };
  host.addEventListener('popstate', arrive);

  return {
    /** The app now shows this trail: push the screens it opened, step back over the ones it closed. */
    show(trail: string[]) {
      wanted = trail;
      settle();
    },
    stop() {
      host.removeEventListener('popstate', arrive);
    },
  };
}

// One stack for the page. It outlives the remount that follows a login or logout.
let stack: ReturnType<typeof createBackStack> | undefined;
let showTrail: ((trail: string[]) => void) | undefined;

/**
 * Makes the back button close the top screen of `trail`. `restore` gets the trail
 * of the entry the reader went back (or forward) to and shows as much of it as it can.
 */
export function useBackNavigation(trail: string[], restore: (trail: string[]) => void, enabled = true) {
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!enabled) return;
    stack ??= createBackStack(window, trail => showTrail?.(trail));
    // The render after a restore brings the history in line with what could be shown.
    showTrail = trail => { restore(trail); refresh(); };
    stack.show(trail);
    return () => { showTrail = undefined; };
  });
}
