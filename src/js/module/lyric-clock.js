/**
 * The lyric playhead: a clock that runs on its own frames and is *steered* by
 * the player's readings rather than set by them. Ported verbatim from
 * BitChord/web (app/src/lyrics/clock.ts).
 */
const LyricClock = (() => {
  const OUTLIER_MS = 250;
  const RATE_SLACK = 0.2;
  const UNSETTLED_RATE_SLACK = 0.75;
  const MAX_REJECTIONS = 2;
  const MIN_RATE_SPAN_MS = 900;
  const RATE_WINDOW_MS = 4000;
  const HISTORY = 16;
  const MIN_PAIR_SPAN_MS = 300;
  const PAIR_LEARNING = 0.5;
  const MIN_RATE = 0.25;
  const MAX_RATE = 4;
  const CORRECTION_MS = 600;
  const MAX_SLEW = 0.25;
  const MAX_SLOW = 0.5;
  const GLIDE_FROM_MS = 300;
  const GLIDE_MS = 260;
  const GLIDE_MAX_MS = 2000;
  const LOST_MS = 3000;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const smoothstep = (fraction) => {
    const t = clamp(fraction, 0, 1);
    return t * t * (3 - 2 * t);
  };

  class LyricClockImpl {
    constructor(startMs = 0) {
      this.displayedMs = startMs;
      this.lastNowMs = Number.NaN;
      this.lastReportMs = Number.MIN_SAFE_INTEGER;
      this.lastSampledAtMs = Number.NaN;
      this.heldAtMs = Number.NEGATIVE_INFINITY;
      this.lastDiscontinuity = null;
      this.jumpPending = false;
      this.anchorAtMs = Number.NaN;
      this.anchorMs = 0;
      this.rate = 1;
      this.historyAt = [];
      this.historyMs = [];
      this.rateSettled = false;
      this.suspectAtMs = Number.NaN;
      this.suspectMs = 0;
      this.rejections = 0;
      this.glideStartMs = Number.NaN;
      this.glideOffsetMs = 0;
    }

    restart() {
      this.lastNowMs = Number.NaN;
      this.jumpPending = false;
      this.glideStartMs = Number.NaN;
      this._clearSuspect();
    }

    hold(positionMs, nowMs) {
      this.restart();
      this.displayedMs = positionMs;
      this.heldAtMs = nowMs;
    }

    frame(nowMs, reportedMs, sampledAtMs, discontinuity) {
      const firstOfRun = Number.isNaN(this.lastNowMs);
      if (discontinuity !== this.lastDiscontinuity) {
        if (this.lastDiscontinuity !== null && !firstOfRun) this.jumpPending = true;
        this.lastDiscontinuity = discontinuity;
      }
      const isNew =
        reportedMs !== this.lastReportMs || (!Number.isNaN(sampledAtMs) && sampledAtMs !== this.lastSampledAtMs);
      this.lastReportMs = reportedMs;
      this.lastSampledAtMs = sampledAtMs;

      if (firstOfRun) {
        this.lastNowMs = nowMs;
        const takenAt = Number.isNaN(sampledAtMs) || sampledAtMs <= this.heldAtMs ? nowMs : Math.min(sampledAtMs, nowMs);
        this._anchor(takenAt, reportedMs);
        this.displayedMs = this._targetAt(nowMs);
        return Math.trunc(this.displayedMs);
      }

      const dt = Math.max(0, nowMs - this.lastNowMs);
      this.lastNowMs = nowMs;
      this._advance(nowMs, dt);

      if (isNew) {
        const takenAt = Number.isNaN(sampledAtMs) ? nowMs : Math.min(sampledAtMs, nowMs);
        if (takenAt >= this.anchorAtMs || this.jumpPending) this._take(nowMs, takenAt, reportedMs);
      }
      return Math.trunc(this.displayedMs);
    }

    _take(nowMs, takenAt, reportedMs) {
      if (this.jumpPending) {
        this.jumpPending = false;
        this._clearSuspect();
        this._anchor(takenAt, reportedMs);
        this._jumpTo(nowMs);
        return;
      }
      const elapsed = takenAt - this.anchorAtMs;
      if (Math.abs(reportedMs - (this.anchorMs + elapsed * this.rate)) <= this._tolerance(elapsed)) {
        this._clearSuspect();
        this._anchor(takenAt, reportedMs, true);
        return;
      }
      const sinceSuspect = takenAt - this.suspectAtMs;
      const agrees =
        !Number.isNaN(this.suspectAtMs) &&
        sinceSuspect >= 0 &&
        Math.abs(reportedMs - (this.suspectMs + sinceSuspect * this.rate)) <= this._tolerance(sinceSuspect);
      this.rejections++;
      if (agrees) {
        const firstAt = this.suspectAtMs;
        const first = this.suspectMs;
        this._clearSuspect();
        this._anchor(firstAt, first);
        this._anchor(takenAt, reportedMs, true);
      } else if (this.rejections > MAX_REJECTIONS) {
        this._clearSuspect();
        this._anchor(takenAt, reportedMs);
      } else {
        this.suspectAtMs = takenAt;
        this.suspectMs = reportedMs;
      }
    }

    _tolerance(elapsedMs) {
      return OUTLIER_MS + Math.abs(elapsedMs) * (this.rateSettled ? RATE_SLACK : UNSETTLED_RATE_SLACK);
    }

    _anchor(atMs, positionMs, continues = false) {
      this.anchorAtMs = atMs;
      this.anchorMs = positionMs;
      if (!continues) {
        this.historyAt = [];
        this.historyMs = [];
      }
      if (this.historyAt.length === HISTORY) {
        this.historyAt.shift();
        this.historyMs.shift();
      }
      this.historyAt.push(atMs);
      this.historyMs.push(this.anchorMs);
      this._learnRate();
    }

    _learnRate() {
      const newest = this.historyAt.length - 1;
      if (newest < 1) return;
      let oldest = 0;
      while (oldest < newest && this.historyAt[newest] - this.historyAt[oldest] > RATE_WINDOW_MS) oldest++;
      const span = this.historyAt[newest] - this.historyAt[oldest];
      if (span >= MIN_RATE_SPAN_MS) {
        this.rate = clamp((this.historyMs[newest] - this.historyMs[oldest]) / span, MIN_RATE, MAX_RATE);
        this.rateSettled = true;
        return;
      }
      const pairSpan = this.historyAt[newest] - this.historyAt[newest - 1];
      if (!this.rateSettled && pairSpan >= MIN_PAIR_SPAN_MS) {
        const measured = clamp((this.historyMs[newest] - this.historyMs[newest - 1]) / pairSpan, MIN_RATE, MAX_RATE);
        this.rate += (measured - this.rate) * PAIR_LEARNING;
      }
    }

    _clearSuspect() {
      this.suspectAtMs = Number.NaN;
      this.rejections = 0;
    }

    _advance(nowMs, dt) {
      const target = this._targetAt(nowMs);
      const step = dt * this.rate;
      const error = target - (this.displayedMs + step);
      if (!Number.isNaN(this.glideStartMs)) {
        const progress = (nowMs - this.glideStartMs) / GLIDE_MS;
        if (progress >= 1) {
          this.displayedMs = target;
          this.glideStartMs = Number.NaN;
        } else {
          this.displayedMs = target + this.glideOffsetMs * (1 - smoothstep(progress));
        }
      } else if (error <= -LOST_MS || error >= LOST_MS) {
        this.displayedMs = target;
      } else if (error >= GLIDE_FROM_MS) {
        this._startGlide(nowMs - dt, this.displayedMs - (target - step));
        this.displayedMs = target + this.glideOffsetMs * (1 - smoothstep(dt / GLIDE_MS));
      } else {
        const closing = error * (dt / (dt + CORRECTION_MS));
        this.displayedMs += step + clamp(closing, -MAX_SLOW * step, MAX_SLEW * step);
      }
    }

    _jumpTo(nowMs) {
      const offset = this.displayedMs - this._targetAt(nowMs);
      if (Math.abs(offset) > GLIDE_MAX_MS) {
        this.displayedMs = this._targetAt(nowMs);
        this.glideStartMs = Number.NaN;
      } else {
        this._startGlide(nowMs, offset);
      }
    }

    _startGlide(startMs, offsetMs) {
      this.glideStartMs = startMs;
      this.glideOffsetMs = offsetMs;
    }

    _targetAt(atMs) {
      return this.anchorMs + (atMs - this.anchorAtMs) * this.rate;
    }
  }

  return LyricClockImpl;
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = LyricClock;
}
