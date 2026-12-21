import {haversineMeters} from './gpsFilter';
import type {LiveChatMessage, LiveRoomPeer} from '../types/liveRoom';

export const DEFAULT_HOP_RANGE_M = 100;
export const HOP_RANGE_OPTIONS_M = [50, 100, 200, 500] as const;
export const STALE_LOCATION_MS = 60_000;

export type HopRangeMeters = (typeof HOP_RANGE_OPTIONS_M)[number];

export const COMPASS_DIRECTIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export type CompassDirection = (typeof COMPASS_DIRECTIONS)[number];

export interface ChainEdge {
  fromId: string;
  toId: string;
  distanceM: number;
  /** True when this single link is a bridge — losing it splits a group into two disconnected parts. */
  isBridge: boolean;
  /** Fraction of hop range used (0..1). Values >= 0.8 indicate a stretching link. */
  loadRatio: number;
}

export interface IsolatedPeerAlert {
  peerId: string;
  peerName: string;
  peerColor: string;
  nearestMainPeerId: string | null;
  nearestMainPeerName: string | null;
  distanceToMainM: number | null;
  gapBeyondRangeM: number | null;
  bearingDeg: number | null;
  compassDir: CompassDirection | null;
}

export interface PeerChainStatus {
  peerId: string;
  name: string;
  color: string;
  hasLocation: boolean;
  isStale: boolean;
  locationAgeSec: number | null;
  inMainGroup: boolean;
  componentIndex: number;
  directNeighborCount: number;
  /** Minimum peer distance among everyone else sharing fresh location (meters). */
  nearestPeerDistanceM: number | null;
  nearestPeerName: string | null;
  /** Shortest hop count from the main-group anchor peer (0 for anchor, null if separated). */
  hopsFromMainAnchor: number | null;
  /** Compass bearing toward nearest main-group member when separated. */
  returnBearingDeg: number | null;
  returnCompassDir: CompassDirection | null;
  distanceToMainM: number | null;
  label: string; // e.g. p1, p2, ...
}

export interface ChainSafetySummary {
  hopRangeM: number;
  totalRoomPeers: number;
  locatedPeerCount: number;
  stalePeerCount: number;
  stalePeerIds: string[];
  missingLocationCount: number;
  componentCount: number;
  mainGroupSize: number;
  mainGroupIds: string[];
  /** Connected chain edges within hopRangeM across fresh located peers only. */
  edges: ChainEdge[];
  bridgeEdgeCount: number;
  /** Fresh located peers outside the largest connected chain (main group). */
  isolatedPeers: IsolatedPeerAlert[];
  /** True if self is sharing a fresh location and cannot reach the main group. */
  selfIsolated: boolean;
  selfAlert: IsolatedPeerAlert | null;
  /** True if self is in a chain of 2+ peers with at least one link near the limit (>=80% range). */
  hasWeakLink: boolean;
  peerStatuses: PeerChainStatus[];
}

export interface ChainAnalysisOptions {
  nowMs?: number;
  staleAfterMs?: number;
}

export function bearingDegrees(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): number {
  const toRad = Math.PI / 180;
  const lat1 = fromLat * toRad;
  const lat2 = toLat * toRad;
  const dLng = (toLng - fromLng) * toRad;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

export function bearingToCompass(deg: number): CompassDirection {
  const normalized = ((deg % 360) + 360) % 360;
  const idx = Math.round(normalized / 45) % 8;
  return COMPASS_DIRECTIONS[idx];
}

export function formatMetersCompact(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '0 m';
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${Math.round(meters)} m`;
}

/**
 * Finds bridge edges (cut-edges) using Tarjan's algorithm so we can warn when
 * a single hiker stepping back would split a chain like p1 <-> p2 <-> p3 into two islands.
 */
function findBridgeEdgeKeys(nodeCount: number, adj: number[][]): Set<string> {
  const visited = new Array<boolean>(nodeCount).fill(false);
  const disc = new Array<number>(nodeCount).fill(0);
  const low = new Array<number>(nodeCount).fill(0);
  const bridges = new Set<string>();
  let time = 0;

  const edgeKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

  const dfs = (u: number, parent: number) => {
    visited[u] = true;
    disc[u] = low[u] = ++time;
    for (const v of adj[u]) {
      if (v === parent) continue;
      if (visited[v]) {
        low[u] = Math.min(low[u], disc[v]);
      } else {
        dfs(v, u);
        low[u] = Math.min(low[u], low[v]);
        if (low[v] > disc[u]) {
          bridges.add(edgeKey(u, v));
        }
      }
    }
  };

  for (let i = 0; i < nodeCount; i++) {
    if (!visited[i]) dfs(i, -1);
  }
  return bridges;
}

/**
 * Computes real-time multi-hop peer-to-peer chain connectivity, weak links,
 * stale GPS exclusions, and isolated-hiker return guidance from live GPS positions.
 */
export function analyzeChainSafety(
  peers: LiveRoomPeer[],
  selfPeerId: string | null,
  hopRangeM: number = DEFAULT_HOP_RANGE_M,
  options?: ChainAnalysisOptions
): ChainSafetySummary {
  const safeRange = Number.isFinite(hopRangeM) && hopRangeM >= 10 ? hopRangeM : DEFAULT_HOP_RANGE_M;
  const nowMs = options?.nowMs ?? Date.now();
  const staleAfterMs = options?.staleAfterMs ?? STALE_LOCATION_MS;

  // Deterministic ordering so p1, p2, ... labels stay stable while people move
  const sortedPeers = [...peers].sort((a, b) => {
    if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
    return a.id.localeCompare(b.id);
  });

  const labelById = new Map<string, string>();
  sortedPeers.forEach((p, idx) => labelById.set(p.id, `p${idx + 1}`));

  const stalePeerIds: string[] = [];
  const locatedAll = sortedPeers.filter((p) => Boolean(p.location));
  const located: LiveRoomPeer[] = [];
  for (const p of locatedAll) {
    const ageMs = nowMs - p.location!.updatedAt;
    if (ageMs > staleAfterMs) {
      stalePeerIds.push(p.id);
    } else {
      located.push(p);
    }
  }
  const staleSet = new Set(stalePeerIds);
  const n = located.length;

  const adj: number[][] = Array.from({length: n}, () => []);
  const distMatrix: number[][] = Array.from({length: n}, () => new Array<number>(n).fill(0));
  const rawEdges: Array<{a: number; b: number; distanceM: number}> = [];

  for (let i = 0; i < n; i++) {
    const locI = located[i].location!;
    for (let j = i + 1; j < n; j++) {
      const locJ = located[j].location!;
      const d = haversineMeters(locI.lat, locI.lng, locJ.lat, locJ.lng);
      distMatrix[i][j] = d;
      distMatrix[j][i] = d;
      if (d <= safeRange) {
        adj[i].push(j);
        adj[j].push(i);
        rawEdges.push({a: i, b: j, distanceM: d});
      }
    }
  }

  // Connected components via BFS
  const compOf = new Array<number>(n).fill(-1);
  const components: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (compOf[i] !== -1) continue;
    const compIdx = components.length;
    const members: number[] = [];
    const queue = [i];
    compOf[i] = compIdx;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      members.push(cur);
      for (const next of adj[cur]) {
        if (compOf[next] === -1) {
          compOf[next] = compIdx;
          queue.push(next);
        }
      }
    }
    components.push(members);
  }

  // Main group = largest connected component (ties broken by highest-degree / self membership)
  let mainCompIdx = 0;
  if (components.length > 1) {
    let bestScore = -1;
    components.forEach((members, idx) => {
      const containsSelf = selfPeerId
        ? members.some((m) => located[m].id === selfPeerId)
        : false;
      const score = members.length * 10 + (containsSelf ? 1 : 0);
      if (score > bestScore) {
        bestScore = score;
        mainCompIdx = idx;
      }
    });
  }

  const mainMembers = components[mainCompIdx] ?? [];
  const mainSet = new Set<number>(mainMembers);
  const mainGroupIds = mainMembers.map((i) => located[i].id);

  // Pick main anchor peer (highest degree in main group) for hop counts
  const hopCountFromAnchor = new Array<number | null>(n).fill(null);
  if (mainMembers.length > 0) {
    let anchor = mainMembers[0];
    for (const m of mainMembers) {
      if (adj[m].length > adj[anchor].length) anchor = m;
    }
    const queue = [anchor];
    hopCountFromAnchor[anchor] = 0;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const next of adj[cur]) {
        if (hopCountFromAnchor[next] === null) {
          hopCountFromAnchor[next] = (hopCountFromAnchor[cur] ?? 0) + 1;
          queue.push(next);
        }
      }
    }
  }

  const bridgeKeys = findBridgeEdgeKeys(n, adj);
  const edges: ChainEdge[] = rawEdges.map((e) => {
    const key = e.a < e.b ? `${e.a}:${e.b}` : `${e.b}:${e.a}`;
    return {
      fromId: located[e.a].id,
      toId: located[e.b].id,
      distanceM: e.distanceM,
      isBridge: bridgeKeys.has(key),
      loadRatio: Math.min(1, e.distanceM / safeRange),
    };
  });

  const bridgeEdgeCount = edges.filter((e) => e.isBridge).length;
  const hasWeakLink = edges.some((e) => e.loadRatio >= 0.8);

  const isolatedPeers: IsolatedPeerAlert[] = [];
  const statusById = new Map<string, PeerChainStatus>();

  for (let i = 0; i < n; i++) {
    const p = located[i];
    const inMain = mainSet.has(i);

    let nearestIdx: number | null = null;
    let nearestDist = Infinity;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      if (distMatrix[i][j] < nearestDist) {
        nearestDist = distMatrix[i][j];
        nearestIdx = j;
      }
    }

    let nearestMainIdx: number | null = null;
    let nearestMainDist = Infinity;
    if (!inMain && mainMembers.length > 0) {
      for (const m of mainMembers) {
        if (distMatrix[i][m] < nearestMainDist) {
          nearestMainDist = distMatrix[i][m];
          nearestMainIdx = m;
        }
      }
    }

    const bearingDeg =
      nearestMainIdx !== null
        ? bearingDegrees(
            p.location!.lat,
            p.location!.lng,
            located[nearestMainIdx].location!.lat,
            located[nearestMainIdx].location!.lng
          )
        : null;
    const compassDir = bearingDeg !== null ? bearingToCompass(bearingDeg) : null;

    const ageSec = Math.max(0, Math.round((nowMs - p.location!.updatedAt) / 1000));
    const status: PeerChainStatus = {
      peerId: p.id,
      name: p.name,
      color: p.color,
      hasLocation: true,
      isStale: false,
      locationAgeSec: ageSec,
      inMainGroup: inMain,
      componentIndex: compOf[i],
      directNeighborCount: adj[i].length,
      nearestPeerDistanceM: nearestIdx !== null ? nearestDist : null,
      nearestPeerName: nearestIdx !== null ? located[nearestIdx].name : null,
      hopsFromMainAnchor: hopCountFromAnchor[i],
      returnBearingDeg: bearingDeg,
      returnCompassDir: compassDir,
      distanceToMainM: nearestMainIdx !== null ? nearestMainDist : null,
      label: labelById.get(p.id) ?? 'p?',
    };
    statusById.set(p.id, status);

    if (!inMain && n >= 2) {
      isolatedPeers.push({
        peerId: p.id,
        peerName: p.name,
        peerColor: p.color,
        nearestMainPeerId: nearestMainIdx !== null ? located[nearestMainIdx].id : null,
        nearestMainPeerName: nearestMainIdx !== null ? located[nearestMainIdx].name : null,
        distanceToMainM: nearestMainIdx !== null ? nearestMainDist : null,
        gapBeyondRangeM:
          nearestMainIdx !== null ? Math.max(0, nearestMainDist - safeRange) : null,
        bearingDeg,
        compassDir,
      });
    }
  }

  // Sort isolated alerts farthest-first so leaders spot the most separated hiker first
  isolatedPeers.sort((a, b) => (b.distanceToMainM ?? 0) - (a.distanceToMainM ?? 0));

  const peerStatuses: PeerChainStatus[] = sortedPeers.map((p) => {
    const existing = statusById.get(p.id);
    if (existing) return existing;
    const isStale = staleSet.has(p.id);
    const ageSec = p.location
      ? Math.max(0, Math.round((nowMs - p.location.updatedAt) / 1000))
      : null;
    return {
      peerId: p.id,
      name: p.name,
      color: p.color,
      hasLocation: Boolean(p.location),
      isStale,
      locationAgeSec: ageSec,
      inMainGroup: false,
      componentIndex: -1,
      directNeighborCount: 0,
      nearestPeerDistanceM: null,
      nearestPeerName: null,
      hopsFromMainAnchor: null,
      returnBearingDeg: null,
      returnCompassDir: null,
      distanceToMainM: null,
      label: labelById.get(p.id) ?? 'p?',
    };
  });

  const selfAlert = selfPeerId
    ? (isolatedPeers.find((a) => a.peerId === selfPeerId) ?? null)
    : null;

  return {
    hopRangeM: safeRange,
    totalRoomPeers: sortedPeers.length,
    locatedPeerCount: n,
    stalePeerCount: stalePeerIds.length,
    stalePeerIds,
    missingLocationCount: sortedPeers.length - locatedAll.length,
    componentCount: components.length,
    mainGroupSize: mainMembers.length,
    mainGroupIds,
    edges,
    bridgeEdgeCount,
    isolatedPeers,
    selfIsolated: Boolean(selfAlert),
    selfAlert,
    hasWeakLink,
    peerStatuses,
  };
}

// === Roll Call Check-In Helpers (derived from room chat history — zero server changes) ===

export const ROLL_CALL_PREFIX = '[ROLL CALL]';
export const ROLL_CALL_OK_PREFIX = '[OK]';

export interface RollCallSummary {
  active: boolean;
  startedAt: number | null;
  startedByName: string | null;
  checkedInIds: string[];
  waitingPeers: LiveRoomPeer[];
  selfCheckedIn: boolean;
}

export function buildRollCallSummary(
  messages: LiveChatMessage[],
  peers: LiveRoomPeer[],
  selfPeerId: string | null
): RollCallSummary {
  let lastCallMsg: LiveChatMessage | null = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.text.trim().toUpperCase().startsWith(ROLL_CALL_PREFIX)) {
      lastCallMsg = m;
      break;
    }
  }

  if (!lastCallMsg) {
    return {
      active: false,
      startedAt: null,
      startedByName: null,
      checkedInIds: [],
      waitingPeers: [],
      selfCheckedIn: false,
    };
  }

  const checkedInSet = new Set<string>([lastCallMsg.peerId]);
  for (const m of messages) {
    if (m.timestamp >= lastCallMsg.timestamp && m.text.trim().toUpperCase().startsWith(ROLL_CALL_OK_PREFIX)) {
      checkedInSet.add(m.peerId);
    }
  }

  const presentIds = new Set(peers.map((p) => p.id));
  const checkedInIds = Array.from(checkedInSet).filter((id) => presentIds.has(id));
  const waitingPeers = peers.filter((p) => !checkedInSet.has(p.id));

  return {
    active: true,
    startedAt: lastCallMsg.timestamp,
    startedByName: lastCallMsg.peerName,
    checkedInIds,
    waitingPeers,
    selfCheckedIn: selfPeerId ? checkedInSet.has(selfPeerId) : false,
  };
}

// === Multi-Hop Mesh Packet Contract (for Native Multipeer Connectivity / Nearby Connections) ===

export type MeshPacketKind = 'location' | 'alert' | 'chat';

export interface MeshPacket<T = unknown> {
  id: string;
  roomId: string;
  originPeerId: string;
  originName: string;
  kind: MeshPacketKind;
  ttl: number;
  hopCount: number;
  timestamp: number;
  payload: T;
}

const DEFAULT_MAX_SEEN_PACKETS = 500;
const DEFAULT_MESH_TTL = 10;

/**
 * Room-scoped packet deduplicator and TTL forwarder used by native offline mesh adapters
 * (p1 <-> p2 <-> p3 ... <-> p20) to avoid broadcast loops while relaying packets across hops.
 */
export class MeshRelayRouter {
  private seenIds: string[] = [];
  private seenSet = new Set<string>();
  private readonly maxSeen: number;

  constructor(maxSeen: number = DEFAULT_MAX_SEEN_PACKETS) {
    this.maxSeen = maxSeen;
  }

  createPacket<T>(params: {
    roomId: string;
    originPeerId: string;
    originName: string;
    kind: MeshPacketKind;
    payload: T;
    ttl?: number;
  }): MeshPacket<T> {
    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `mp_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    this.markSeen(id);
    return {
      id,
      roomId: params.roomId,
      originPeerId: params.originPeerId,
      originName: params.originName,
      kind: params.kind,
      ttl: Math.max(1, Math.min(20, Math.floor(params.ttl ?? DEFAULT_MESH_TTL))),
      hopCount: 0,
      timestamp: Date.now(),
      payload: params.payload,
    };
  }

  /**
   * Processes an incoming packet for `localRoomId`.
   * Returns `{ accept, forward }` where `forward` is the decremented-TTL copy to relay to neighbors.
   */
  receive<T>(
    packet: MeshPacket<T>,
    localRoomId: string
  ): {accept: boolean; forward: MeshPacket<T> | null} {
    if (!packet || typeof packet.id !== 'string' || !packet.id) {
      return {accept: false, forward: null};
    }
    if (packet.roomId !== localRoomId) {
      return {accept: false, forward: null};
    }
    if (this.seenSet.has(packet.id)) {
      return {accept: false, forward: null};
    }
    this.markSeen(packet.id);

    const nextTtl = Math.floor(packet.ttl) - 1;
    const forward: MeshPacket<T> | null =
      nextTtl > 0
        ? {
            ...packet,
            ttl: nextTtl,
            hopCount: Math.max(0, Math.floor(packet.hopCount)) + 1,
          }
        : null;

    return {accept: true, forward};
  }

  reset(): void {
    this.seenIds = [];
    this.seenSet.clear();
  }

  private markSeen(id: string): void {
    if (this.seenSet.has(id)) return;
    this.seenSet.add(id);
    this.seenIds.push(id);
    if (this.seenIds.length > this.maxSeen) {
      const oldest = this.seenIds.shift();
      if (oldest) this.seenSet.delete(oldest);
    }
  }
}
