// Keep credentials in memory and pass them only to the upstream process factory.
export function lazyUpstream(create, readCredential, { onAuthFailure } = {}) {
  let current;
  const generations = new Set();
  let stopped = false;

  function close(generation) {
    return generation.closing ??= Promise.resolve(generation.starting)
      .catch(() => {})
      .then(() => generation.upstream.close())
      .finally(() => generations.delete(generation));
  }

  function retire(generation) {
    if (generation && generation !== current && generation.active === 0) {
      return close(generation).catch(() => {});
    }
  }

  return new Proxy({}, {
    get(_, method) {
      if (method === 'close') return async () => {
        stopped = true;
        current = undefined;
        await Promise.allSettled([...generations].map(close));
      };

      return async (...args) => {
        if (stopped) throw new Error('LeetCode upstream is closed');
        const credential = readCredential();
        if (!current || current.credential !== credential) {
          const previous = current;
          current = { credential, upstream: create(credential), active: 0 };
          generations.add(current);
          void retire(previous);
        }
        const generation = current;
        generation.active++;
        try {
          const { upstream } = generation;
          if (!generation.starting && !upstream.client?.alive) {
            generation.starting = upstream.start().finally(() => { generation.starting = null; });
          }
          try {
            await generation.starting;
            const result = await upstream[method](...args);
            if (generation === current && method === 'userStatus' && result?.isSignedIn === false) {
              onAuthFailure?.();
            }
            return result;
          } catch (error) {
            let authFailed = error?.code === 'auth';
            if (onAuthFailure && generation === current && method !== 'userStatus' &&
                error?.code === 'upstream' && /not authenticated or blocked/i.test(error.message)) {
              // Upstream uses the same message for expired credentials and access blocks.
              try { authFailed = (await upstream.userStatus()).isSignedIn === false; }
              catch (statusError) { authFailed = statusError?.code === 'auth'; }
            }
            if (generation === current && authFailed) onAuthFailure?.();
            throw error;
          }
        } finally {
          generation.active--;
          await retire(generation);
        }
      };
    },
  });
}
