import {
  SHARED_CHAMPION_WAVE_ENEMY_COUNT,
  computeAccuracyPercent,
  getWaveKillValue,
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

  recordKill(isHeadshot: boolean): void {
    this.kills++;
    this.wave.kills++;
    if (isHeadshot) {
      this.headshots++;
      this.wave.headshots++;
    }
    const waveNumber = Math.ceil(this.kills / SHARED_CHAMPION_WAVE_ENEMY_COUNT);
    const points = getWaveKillValue(waveNumber) * (isHeadshot ? 2 : 1);
    this.score += points;
    this.wave.score += points;
  }

  get accuracy(): number {
    return computeAccuracyPercent(this.shotsHit, this.shotsFired);
  }
}
