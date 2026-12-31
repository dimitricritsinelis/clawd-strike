import type { GameplayProfileIdentity } from "../../../shared/gameplayProfile.js";
import {
  getWavesCleared,
  calculateSharedChampionScore,
  computeAccuracyPercent,
  SHARED_CHAMPION_SCORE_RULESET,
  type SharedChampionRunDeathCause,
  type SharedChampionRunSummary,
} from "../../../shared/highScore";

import type { BuffType, BuffUsageSummary } from "../../../shared/buffUsage.js";
import { CHECKPOINT_KILLS, MAX_RUN_SPLITS, SPLIT_INTERVAL_MS, type HumanRunSplit } from "../../../shared/humanRunEvidence.js";
import { RunBuffUsage } from "./runBuffUsage.js";

type SharedChampionCompetitiveTelemetry = Readonly<{
  kills: number;
  extraKills: number;
  headshots: number;
  headshotsPerWave: readonly number[];
  shotsFired: number;
  shotsHit: number;
}>;

export type SharedChampionRunCompletion<TSession> = Readonly<{
  identity: GameplayProfileIdentity;
  generation: number;
  activeTimeS: number;
  telemetry: SharedChampionCompetitiveTelemetry;
  buffUsage: BuffUsageSummary;
  splits?: HumanRunSplit[];
  sessionPromise: Promise<TSession | null>;
}>;

export function createSharedChampionRunSummary<TSession>(
  completion: SharedChampionRunCompletion<TSession> | null,
  deathCause: SharedChampionRunDeathCause,
): SharedChampionRunSummary {
  const telemetry = completion?.telemetry ?? {
    kills: 0,
    extraKills: 0,
    headshots: 0,
    headshotsPerWave: [],
    shotsFired: 0,
    shotsHit: 0,
  };
  const headshotsPerWave = [...telemetry.headshotsPerWave];
  return {
    // The wire format requires positive tenths. If death beats the start
    // response, 0.1s is a protocol floor inside the server's wall tolerance;
    // no pre-session time or telemetry is attributed to the episode.
    survivalTimeS: completion
      ? Math.max(0.1, Math.round(Math.max(0, completion.activeTimeS) * 10) / 10)
      : 0,
    kills: telemetry.kills,
    extraKills: telemetry.extraKills,
    ...(completion ? { buffUsage: completion.buffUsage } : {}),
    ...(completion?.splits ? { splits: completion.splits } : {}),
    headshots: telemetry.headshots,
    headshotsPerWave,
    shotsFired: telemetry.shotsFired,
    shotsHit: telemetry.shotsHit,
    accuracy: computeAccuracyPercent(telemetry.shotsHit, telemetry.shotsFired),
    finalScore: calculateSharedChampionScore(
      telemetry.kills, headshotsPerWave, SHARED_CHAMPION_SCORE_RULESET, completion?.identity,
    ),
    deathCause,
  };
}

type SendCheckpoint<T> = (session: T, split: HumanRunSplit) => void;

type RunEpisode<TSession> = {
  evidence?: {
    send?: SendCheckpoint<TSession>;
    splits: HumanRunSplit[];
    intervalMs: number;
  };
  generation: number;
  activeTimeS: number;
  sessionReady: boolean;
  activeFrame: boolean;
  completed: boolean;
  canceled: boolean;
  buffs: RunBuffUsage;
  telemetry: {
    kills: number;
    extraKills: number;
    headshots: number;
    headshotsPerWave: number[];
    shotsFired: number;
    shotsHit: number;
  };
  sessionPromise: Promise<TSession | null>;
};

/**
 * Owns the asynchronous score-session lifecycle independently of the gameplay
 * run lifecycle. An episode's start promise can resolve after death or restart
 * without ever becoming the current episode for a different run.
 */
export class SharedChampionRunLifecycle<TSession> {
  private nextGeneration = 0;
  private current: RunEpisode<TSession> | null = null;

  constructor(private readonly identity: GameplayProfileIdentity) {}

  begin(
    startSession: () => Promise<TSession | null>,
    activeBuffs?: () => readonly { type: BuffType }[],
    checkpoint?: SendCheckpoint<TSession>,
  ): number {
    this.cancelCurrent();

    const episode: RunEpisode<TSession> = {
      generation: ++this.nextGeneration,
      ...(checkpoint && this.identity.profileId !== "desktop-agent" ? {
        evidence: { send: checkpoint, splits: [], intervalMs: SPLIT_INTERVAL_MS },
      } : {}),
      activeTimeS: 0,
      sessionReady: false,
      activeFrame: false,
      completed: false,
      canceled: false,
      buffs: new RunBuffUsage(),
      telemetry: {
        kills: 0,
        extraKills: 0,
        headshots: 0,
        headshotsPerWave: [],
        shotsFired: 0,
        shotsHit: 0,
      },
      sessionPromise: Promise.resolve(null),
    };

    let started: Promise<TSession | null>;
    try {
      started = startSession();
    } catch {
      started = Promise.resolve(null);
    }
    episode.sessionPromise = started
      .catch(() => null)
      .then((session) => {
        if (episode.canceled || session === null) {
          return null;
        }
        // A slow start can leave buffs active when competitive timing begins.
        if (!episode.completed && activeBuffs) {
          for (const { type } of activeBuffs()) episode.buffs.activate(type, 0, "carried");
        }
        episode.sessionReady = true;
        return session;
      });
    this.current = episode;
    return episode.generation;
  }

  beginActiveFrame(deltaS: number): void {
    const episode = this.current;
    if (
      !episode
      || episode.completed
      || episode.canceled
      || !episode.sessionReady
      || !Number.isFinite(deltaS)
      || deltaS <= 0
    ) {
      if (episode) episode.activeFrame = false;
      return;
    }
    episode.activeFrame = true;
    episode.activeTimeS += deltaS;
  }

  endActiveFrame(): void {
    const episode = this.current;
    if (!episode?.activeFrame) return;
    episode.activeFrame = false;
    const evidence = episode.evidence;
    if (!evidence) return;
    const ms = Math.round(episode.activeTimeS * 1000);
    const due = ms >= (evidence.splits.length + 1) * evidence.intervalMs;
    const crossed = evidence.send && episode.telemetry.kills >= CHECKPOINT_KILLS;
    if (!due && !crossed) return;
    const split = this.split(episode);
    if (evidence.send && crossed) {
      const send = evidence.send;
      delete evidence.send;
      // The client owns the response promise. Never await it on a gameplay frame.
      void episode.sessionPromise.then(session => {
        if (session && !episode.canceled) send(session, split);
      }).catch(() => {});
    }
    if (due) {
      evidence.splits.push(split);
      // Preserve evenly-spaced evidence for multi-hour runs with bounded storage.
      if (evidence.splits.length === MAX_RUN_SPLITS) {
        evidence.splits = evidence.splits.filter((_, i) => i % 2 === 1);
        evidence.intervalMs *= 2;
      }
    }
  }

  private split(episode: RunEpisode<TSession>): HumanRunSplit {
    const t = episode.telemetry;
    return [Math.round(episode.activeTimeS * 1000), t.kills, t.headshots, t.shotsFired, t.shotsHit, t.extraKills];
  }

  // Walk-over pickups and expiry resolve just after endActiveFrame at the same timestamp.
  recordBuffPickup(type: BuffType, bonus: boolean): void {
    const episode = this.current;
    if (episode?.sessionReady) episode.buffs.activate(type, episode.activeTimeS, bonus ? "bonus" : "pickup");
  }

  recordBuffExpiry(type: BuffType): void {
    const episode = this.current;
    if (episode?.sessionReady) episode.buffs.expire(type, episode.activeTimeS);
  }

  recordShotFired(): void {
    const episode = this.getActiveTelemetryEpisode();
    if (!episode) return;
    episode.telemetry.shotsFired += 1;
  }

  recordShotHit(killsThisBullet = 0): void {
    const episode = this.getActiveTelemetryEpisode();
    if (!episode || episode.telemetry.shotsHit >= episode.telemetry.shotsFired) return;
    episode.telemetry.shotsHit += 1;
    // recordKill still owns scoring, including the individual kill feed events.
    episode.telemetry.extraKills += Math.max(0, killsThisBullet - 1);
  }

  recordKill(isHeadshot: boolean): void {
    const episode = this.getActiveTelemetryEpisode();
    if (!episode) return;
    const waveIndex = getWavesCleared(episode.telemetry.kills, SHARED_CHAMPION_SCORE_RULESET, this.identity);
    while (episode.telemetry.headshotsPerWave.length <= waveIndex) {
      episode.telemetry.headshotsPerWave.push(0);
    }
    episode.telemetry.kills += 1;
    episode.buffs.kill();
    if (!isHeadshot) return;
    episode.telemetry.headshots += 1;
    episode.telemetry.headshotsPerWave[waveIndex] =
      (episode.telemetry.headshotsPerWave[waveIndex] ?? 0) + 1;
  }

  complete(): SharedChampionRunCompletion<TSession> | null {
    const episode = this.current;
    if (!episode || episode.completed || episode.canceled) {
      return null;
    }
    this.endActiveFrame();
    episode.completed = true;
    const splits = episode.evidence?.splits;
    if (splits) {
      const last = this.split(episode);
      if (splits.at(-1)?.[0] === last[0]) splits.pop();
      splits.push(last);
    }
    episode.activeFrame = false;
    this.current = null;
    return Object.freeze({
      identity: this.identity,
      generation: episode.generation,
      activeTimeS: episode.activeTimeS,
      buffUsage: episode.buffs.finish(episode.activeTimeS),
      ...(splits && { splits }),
      telemetry: Object.freeze({
        kills: episode.telemetry.kills,
        extraKills: episode.telemetry.extraKills,
        headshots: episode.telemetry.headshots,
        headshotsPerWave: Object.freeze([...episode.telemetry.headshotsPerWave]),
        shotsFired: episode.telemetry.shotsFired,
        shotsHit: episode.telemetry.shotsHit,
      }),
      sessionPromise: episode.sessionPromise,
    });
  }

  cancelCurrent(): void {
    if (!this.current) return;
    this.current.canceled = true;
    this.current = null;
  }

  getCurrentGeneration(): number | null {
    return this.current?.generation ?? null;
  }

  async whenCurrentSessionReady(): Promise<boolean> {
    const episode = this.current;
    if (!episode) return false;
    await episode.sessionPromise;
    return this.current === episode && episode.sessionReady;
  }

  getIsCurrentSessionReady(): boolean {
    return this.current?.sessionReady === true;
  }

  private getActiveTelemetryEpisode(): RunEpisode<TSession> | null {
    const episode = this.current;
    if (
      !episode
      || episode.completed
      || episode.canceled
      || !episode.sessionReady
      || !episode.activeFrame
    ) {
      return null;
    }
    return episode;
  }
}
