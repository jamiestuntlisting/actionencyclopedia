import { useEffect, useState } from 'react';

/** Moves to another page of the app without reloading it. */
export function navigate(path: string) {
  history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function usePath(): string {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  return path;
}

/** Makes an ordinary link move within the app, while still opening in a new tab when asked to. */
export function linkProps(path: string) {
  return {
    href: path,
    onClick: (e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; button: number; preventDefault(): void }) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      navigate(path);
    },
  };
}

/** The part of the address after "?", kept up to date as filters change. */
export function useSearch(): string {
  const [search, setSearch] = useState(location.search);
  useEffect(() => {
    const on = () => setSearch(location.search);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  return search;
}

/** Changes the filters in the address without adding a step to the Back button. */
export function replaceSearch(params: URLSearchParams) {
  const s = params.toString();
  history.replaceState(null, '', location.pathname + (s ? `?${s}` : ''));
  window.dispatchEvent(new PopStateEvent('popstate'));
}
