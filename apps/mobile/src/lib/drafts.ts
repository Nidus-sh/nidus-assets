import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "@itam/convex/api";
import type { ConvexReactClient } from "convex/react";
import { Directory, File, Paths } from "expo-file-system";
import { useSyncExternalStore } from "react";
import { NETWORK_ERROR } from "./auth";
import { errorMessage } from "./data";
import { uploadToSignedUrl } from "./files";

/**
 * Trips and time saved on the device while Nidus can't be reached (#96).
 * They belong to one person on one backend (`account`), and are sent in order
 * when the app is back online or the person taps Send now.
 */

export type TripInput = Parameters<ConvexReactClient["mutation"]>[1] & Record<string, unknown>;
export type Draft = {
  id: string;
  kind: "trip" | "time";
  account: string;
  createdAt: number;
  input: Record<string, unknown>;
  photoCount: number;
  lastError?: string;
  /** Set once the trip itself is saved, so a retry sends only the photos left. */
  tripId?: string;
  /** Photos already uploaded and recorded (and deleted from the device). */
  photosDone?: number;
};

const KEY = "nidus.offlineDrafts";
const folder = new Directory(Paths.document, "OfflineDrafts");
let drafts: Draft[] = [];
let loaded = false;
let syncing = false;
let snapshot: { drafts: Draft[]; syncing: boolean } = { drafts, syncing };
const listeners = new Set<() => void>();
const notify = () => {
  snapshot = { drafts, syncing };
  listeners.forEach((listener) => listener());
};

async function load() {
  if (loaded) return;
  loaded = true;
  try {
    drafts = JSON.parse((await AsyncStorage.getItem(KEY)) ?? "[]");
  } catch {
    drafts = [];
  }
  notify();
}
void load();

async function persist() {
  await AsyncStorage.setItem(KEY, JSON.stringify(drafts));
  notify();
}

const photo = (id: string, index: number) => new File(folder, `${id}-${index}.jpg`);

/** True when the failure means "no connection", so the entry should be kept as a draft. */
export function isOffline(error: unknown) {
  const message = errorMessage(error);
  return message === NETWORK_ERROR || /network|fetch|connection|offline|timed out/i.test(message);
}

/**
 * Keeps an entry to send later. `progress` says how far a trip already got
 * (saved as `tripId`, with `photosDone` photos recorded), so it is not saved twice;
 * only the photos after those are copied.
 */
export async function addDraft(
  kind: "trip" | "time",
  account: string,
  input: Record<string, unknown>,
  photoUris: string[] = [],
  progress: { tripId?: string; photosDone?: number } = {},
) {
  await load();
  const id = Math.random().toString(36).slice(2, 12);
  const done = progress.photosDone ?? 0;
  if (photoUris.length > done && !folder.exists) folder.create({ intermediates: true });
  photoUris.forEach((uri, index) => {
    if (index >= done) new File(uri).copy(photo(id, index));
  });
  drafts = [...drafts, { id, kind, account, createdAt: Date.now(), input, photoCount: photoUris.length, ...progress }];
  await persist();
}

export async function discardDraft(id: string) {
  const draft = drafts.find((row) => row.id === id);
  if (draft) for (let i = 0; i < draft.photoCount; i += 1) if (photo(id, i).exists) photo(id, i).delete();
  drafts = drafts.filter((row) => row.id !== id);
  await persist();
}

function patchDraft(id: string, patch: Partial<Draft>) {
  drafts = drafts.map((row) => (row.id === id ? { ...row, ...patch } : row));
  return persist();
}

/** How many entries this account has not sent yet. */
export async function unsentDraftCount(account: string) {
  await load();
  return drafts.filter((row) => row.account === account).length;
}

/** Deletes this account's drafts and their photos (sign-out). */
export async function clearAccountDrafts(account: string) {
  await load();
  for (const draft of drafts.filter((row) => row.account === account)) await discardDraft(draft.id);
}

/** Sends this account's drafts, oldest first. Stops at the first network failure. Returns how many went. */
export async function syncDrafts(convex: ConvexReactClient, account: string | null) {
  await load();
  if (!account || syncing) return 0;
  syncing = true;
  notify();
  let sent = 0;
  try {
    for (const draft of drafts.filter((row) => row.account === account).sort((a, b) => a.createdAt - b.createdAt)) {
      try {
        if (draft.kind === "trip") {
          let tripId = draft.tripId;
          if (!tripId) {
            const saved = await convex.mutation(api.mileage.create, draft.input as never);
            tripId = (saved as { tripId: string }).tripId;
            await patchDraft(draft.id, { tripId, lastError: undefined });
          }
          // A photo leaves the device only after the server has recorded it; a failure keeps the rest for the next try.
          for (let index = draft.photosDone ?? 0; index < draft.photoCount; index += 1) {
            const file = photo(draft.id, index);
            if (file.exists) {
              const { uploadUrl } = await convex.mutation(api.mileage.uploadUrl, { tripId: tripId as never, kind: "photo" });
              const storageId = await uploadToSignedUrl(uploadUrl, file.uri, "image/jpeg");
              await convex.mutation(api.mileage.recordFile, {
                tripId: tripId as never,
                kind: "photo",
                storageId,
                fileName: `trip-${index + 1}.jpg`,
                contentType: "image/jpeg",
              });
              file.delete();
            }
            await patchDraft(draft.id, { photosDone: index + 1 });
          }
          await discardDraft(draft.id);
        } else {
          await convex.mutation(api.timeEntries.create, draft.input as never);
          await discardDraft(draft.id);
        }
        sent += 1;
      } catch (error) {
        if (isOffline(error)) break;
        await patchDraft(draft.id, { lastError: errorMessage(error) });
      }
    }
  } finally {
    syncing = false;
    notify();
  }
  return sent;
}

export function useDrafts(kind: "trip" | "time", account: string | null) {
  const state = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
  );
  return {
    drafts: state.drafts.filter((row) => row.kind === kind && row.account === account),
    syncing: state.syncing,
  };
}
