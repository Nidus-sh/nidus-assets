import {
  type PaginatedQueryArgs,
  type PaginatedQueryItem,
  type PaginatedQueryReference,
  type UsePaginatedQueryReturnType,
  useAction,
  useMutation,
  usePaginatedQuery,
  useQueries,
} from "convex/react";
import { type FunctionArgs, type FunctionReference, type FunctionReturnType, getFunctionName } from "convex/server";
import { useIsFocused } from "expo-router";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Alert, AppState } from "react-native";
import { isCancelled } from "./safety";

type AnyQuery = FunctionReference<"query">;

let foregroundListeners: Set<() => void> | null = null;
let isForeground = AppState.currentState !== "background";

function subscribeAppForeground(listener: () => void) {
  if (!foregroundListeners) {
    foregroundListeners = new Set();
    AppState.addEventListener("change", (next) => {
      const nextForeground = next !== "background";
      if (nextForeground !== isForeground) {
        isForeground = nextForeground;
        for (const cb of foregroundListeners ?? []) cb();
      }
    });
  }
  foregroundListeners.add(listener);
  return () => {
    foregroundListeners?.delete(listener);
  };
}

/** True unless the OS moved the app to the background (pauses live WebSocket churn while screen-locked). */
export function useAppForeground() {
  return useSyncExternalStore(subscribeAppForeground, () => isForeground, () => true);
}

/**
 * True when the app is in the foreground AND this navigation screen is focused.
 * Falls back to `true` for components mounted outside a route screen (e.g. root providers).
 */
export function useScreenSubscribed() {
  const foreground = useAppForeground();
  let focused = true;
  try {
    focused = useIsFocused();
  } catch {
    focused = true;
  }
  return foreground && focused;
}

/** Debounces a fast-changing search or override value before triggering Convex queries. */
export function useDebounced<T>(value: T, delayMs = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** Bounded in-memory cache so switching tabs renders last-known data immediately while Convex re-subscribes. */
const MAX_CACHE = 80;
const liveCache = new Map<string, unknown>();
const pageCache = new Map<string, { results: unknown[]; status: "CanLoadMore" | "Exhausted" }>();

function remember<V>(map: Map<string, V>, key: string, value: V) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > MAX_CACHE) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

/** Drop cached query snapshots when the signed-in session or backend changes. */
export function clearQueryCache() {
  liveCache.clear();
  pageCache.clear();
}

export type Live<T> =
  | { status: "loading"; data: undefined; error: null }
  | { status: "error"; data: undefined; error: string }
  | { status: "ready"; data: T; error: null };

/** Server errors arrive as "[Request ID: …] Server Error\nUncaught Error: message\n at …"; keep the message. */
export function errorMessage(error: unknown): string {
  if (!error) return "Something went wrong.";
  const data = (error as { data?: unknown }).data;
  if (data && typeof data === "object" && typeof (data as { message?: unknown }).message === "string") {
    return (data as { message: string }).message;
  }
  if (typeof data === "string" && data.trim()) return data;
  const raw = error instanceof Error ? error.message : String(error);
  const lines = raw.split("\n").map((line) => line.trim());
  const line =
    lines.find((l) => l.startsWith("Uncaught ")) ??
    lines.find((l) => !l.startsWith("[Request ID") && !l.startsWith("at ") && l !== "Server Error");
  if (!line) return "Something went wrong on the server. Try again.";
  const index = line.indexOf("Error: ");
  return index >= 0 ? line.slice(index + 7) : line;
}

/**
 * A live query that reports failures instead of throwing during render
 * (`useQuery` throws, which would take the whole screen down when, say, a
 * permission is missing).
 */
export function useLive<Q extends AnyQuery>(query: Q, args: FunctionArgs<Q> | "skip"): Live<FunctionReturnType<Q>> {
  const subscribed = useScreenSubscribed();
  const effectiveArgs = subscribed ? args : "skip";
  // `api.x.y` is a new proxy on every access, so key the memo by the function's name.
  const name = getFunctionName(query);
  const key = args === "skip" ? "skip" : JSON.stringify(args);
  const effectiveKey = effectiveArgs === "skip" ? "skip" : key;
  const cacheKey = `${name}:${key}`;
  const queries = useMemo(
    () => (effectiveArgs === "skip" ? {} : { value: { query, args: effectiveArgs } }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [name, effectiveKey],
  );
  const result = useQueries(queries as Parameters<typeof useQueries>[0]).value as unknown;
  if (result === undefined) {
    if (args !== "skip" && liveCache.has(cacheKey)) {
      return { status: "ready", data: liveCache.get(cacheKey) as FunctionReturnType<Q>, error: null };
    }
    return { status: "loading", data: undefined, error: null };
  }
  if (result instanceof Error) return { status: "error", data: undefined, error: errorMessage(result) };
  if (args !== "skip") remember(liveCache, cacheKey, result);
  return { status: "ready", data: result as FunctionReturnType<Q>, error: null };
}

/** Paginated live query that keeps the last-loaded page visible while re-subscribing after tab switches. */
export function useLivePage<Query extends PaginatedQueryReference>(
  query: Query,
  args: PaginatedQueryArgs<Query> | "skip",
  options: { initialNumItems: number },
): UsePaginatedQueryReturnType<Query> {
  const subscribed = useScreenSubscribed();
  const effectiveArgs = subscribed ? args : "skip";
  const name = getFunctionName(query);
  const cacheKey = args === "skip" ? null : `${name}:${JSON.stringify(args)}:${options.initialNumItems}`;
  const page = usePaginatedQuery(query, effectiveArgs, options);
  if (cacheKey && page.status !== "LoadingFirstPage") {
    remember(pageCache, cacheKey, {
      results: page.results,
      status: page.status === "Exhausted" ? "Exhausted" : "CanLoadMore",
    });
  }
  if (cacheKey && page.status === "LoadingFirstPage") {
    const cached = pageCache.get(cacheKey);
    if (cached) {
      return {
        results: cached.results as PaginatedQueryItem<Query>[],
        status: cached.status,
        isLoading: false,
        loadMore: page.loadMore,
      };
    }
  }
  return page;
}

/** Wraps a mutation or action: tracks `busy` and shows failures in a native alert. */
export function useRun() {
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T>(work: () => Promise<T>, failureTitle = "Couldn't save"): Promise<T | undefined> => {
    setBusy(true);
    try {
      return await work();
    } catch (error) {
      if (!isCancelled(error)) Alert.alert(failureTitle, errorMessage(error));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, run };
}

export { useAction, useMutation };
