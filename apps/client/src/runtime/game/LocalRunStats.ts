import type { GameplayProfileIdentity } from "../../../../shared/gameplayProfile";
import {
  getWavesCleared,
  computeAccuracyPercent,
  getWaveKillValue,
  SHARED_CHAMPION_SCORE_RULESET,
} from "../../../../shared/highScore";

export type RunScore = Readonly<Pick<LocalRunStats, "kills" | "headshots" | "score">>;

function emptyWave() {
  return { score: 0, kills: 0, headshots: 0, shotsFired: 0, shotsHit: 0 };
}

/** Counts the whole local run, including play before a leaderboard session is ready. */
export class LocalRunStats {
  kills = 0;
  headshots = 0;
  score = 0;
  shotsFired = 0;
  shotsHit = 0;
  wave = emptyWave();

  constructor(private readonly identity: GameplayProfileIdentity) {}

  startWave(): void {
    this.wave = emptyWave();
  }

  recordShotFired(): void {
    this.shotsFired++;
    this.wave.shotsFired++;
  }

  recordShotHit(): void {
    this.shotsHit++;
    this.wave.shotsHit++;
  }

  recordKill(isHeadshot: boolean, managedAgent = false): void {
    this.kills++;
    this.wave.kills++;
    if (isHeadshot) {
      this.headshots++;
      this.wave.headshots++;
    }
    const waveNumber = getWavesCleared(this.kills - 1, SHARED_CHAMPION_SCORE_RULESET, this.identity) + 1;
    const base = getWaveKillValue(waveNumber);
    const premium = managedAgent && this.identity.profileId === "desktop-agent" ? 5 : base;
    const points = isHeadshot ? base + premium : base;
    this.score += points;
    this.wave.score += points;
  }

  get accuracy(): number {
    return computeAccuracyPercent(this.shotsHit, this.shotsFired);
  }
}
