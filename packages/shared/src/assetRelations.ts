/**
 * Asset relationships (parent/child hierarchy, dependencies) and internal
 * hardware components (RAM, NVMe, optics, GPUs) installed inside parent assets.
 */

export const ASSET_RELATION_KINDS = [
  "parent_of",
  "attached_to",
  "powered_by",
  "connected_to",
  "depends_on",
] as const;
export type AssetRelationKind = (typeof ASSET_RELATION_KINDS)[number];

export const ASSET_RELATION_LABELS: Record<AssetRelationKind, string> = {
  parent_of: "Parent of",
  attached_to: "Attached to",
  powered_by: "Powered by",
  connected_to: "Connected to",
  depends_on: "Depends on",
};

export const ASSET_RELATION_INVERSE_LABELS: Record<AssetRelationKind, string> = {
  parent_of: "Child of",
  attached_to: "Has attached",
  powered_by: "Powers",
  connected_to: "Connected to",
  depends_on: "Required by",
};

export const DIRECTIONAL_ACYCLIC_RELATIONS: ReadonlySet<AssetRelationKind> = new Set([
  "parent_of",
  "powered_by",
  "depends_on",
]);

export type AssetRelationEdge = {
  sourceAssetId: string;
  targetAssetId: string;
  kind: AssetRelationKind;
};

/**
 * True if adding `(sourceAssetId -> targetAssetId)` for an acyclic relation kind
 * would create a cycle (including a self-loop).
 */
export function wouldCreateRelationCycle(
  edges: ReadonlyArray<AssetRelationEdge>,
  sourceAssetId: string,
  targetAssetId: string,
  kind: AssetRelationKind,
): boolean {
  if (sourceAssetId === targetAssetId) return true;
  if (!DIRECTIONAL_ACYCLIC_RELATIONS.has(kind)) return false;
  // Walk outgoing edges of the same directional kind starting from targetAssetId;
  // if we can reach sourceAssetId, adding source -> target closes a cycle.
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.kind !== kind) continue;
    const list = adjacency.get(edge.sourceAssetId);
    if (list) list.push(edge.targetAssetId);
    else adjacency.set(edge.sourceAssetId, [edge.targetAssetId]);
  }
  const visited = new Set<string>([targetAssetId]);
  const queue = [targetAssetId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === sourceAssetId) return true;
    for (const next of adjacency.get(cur) ?? []) {
      if (next === sourceAssetId) return true;
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

/**
 * Returns downstream asset IDs that depend on, are powered by, or are children of `assetId`.
 * Used to render impact warnings before marking an infrastructure asset in_repair or retired.
 */
export function collectDownstreamImpact(
  edges: ReadonlyArray<AssetRelationEdge>,
  assetId: string,
): string[] {
  // Downstream means:
  // - source=assetId, kind="parent_of" -> target is a child
  // - target=assetId, kind="depends_on" | "powered_by" | "attached_to" -> source depends on assetId
  const childrenOf = new Map<string, Set<string>>();
  const add = (parent: string, child: string) => {
    let set = childrenOf.get(parent);
    if (!set) {
      set = new Set();
      childrenOf.set(parent, set);
    }
    set.add(child);
  };
  for (const edge of edges) {
    if (edge.kind === "parent_of") {
      add(edge.sourceAssetId, edge.targetAssetId);
    } else if (edge.kind === "depends_on" || edge.kind === "powered_by" || edge.kind === "attached_to") {
      add(edge.targetAssetId, edge.sourceAssetId);
    }
  }
  const impacted = new Set<string>();
  const queue = [assetId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const downstream of childrenOf.get(cur) ?? []) {
      if (downstream !== assetId && !impacted.has(downstream)) {
        impacted.add(downstream);
        queue.push(downstream);
      }
    }
  }
  return [...impacted];
}

export const COMPONENT_CATEGORIES = [
  "memory",
  "storage",
  "network",
  "gpu",
  "power",
  "transceiver",
  "other",
] as const;
export type ComponentCategory = (typeof COMPONENT_CATEGORIES)[number];

export const COMPONENT_CATEGORY_LABELS: Record<ComponentCategory, string> = {
  memory: "Memory (RAM)",
  storage: "Storage (NVMe / SSD / HDD)",
  network: "Network / NIC",
  gpu: "GPU / Accelerator",
  power: "Power supply / Battery",
  transceiver: "Optics / SFP+ / Module",
  other: "Other component",
};

export const COMPONENT_NAME_MAX = 120;
export const COMPONENT_NOTES_MAX = 600;
export const COMPONENT_QTY_MAX = 10_000;
