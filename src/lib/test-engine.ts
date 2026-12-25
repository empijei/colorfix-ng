/**
 * Adaptive psychophysical test engine for measuring L (Protan), M (Deutan),
 * and S (Tritan) chromatic contrast thresholds on the user's display.
 *
 * Protocol:
 * 1. Control plate (high luminance contrast) confirms UI/input comprehension.
 * 2. Screening probe per axis at `SCREEN_CONTRAST` (0.42), followed by a low
 *    confirmation probe (`NORMAL_CONFIRM_CONTRAST = 0.28`) if passed.
 *    Axes that pass both exit early as normal (~2 plates).
 * 3. Any missed axis runs a converging binary-search staircase (5 steps)
 *    between its highest failed contrast and lowest passed contrast to estimate
 *    its Just Noticeable Difference (JND) threshold cleanly.
 */

import { clamp } from "./color-space.js";
import type { ConeAxis, CvdSeverities } from "./machado.js";
import type { PlateAxis } from "./plate-colors.js";

export type TestPhase = "control" | "screen" | "confirm" | "staircase";

export interface PlateSpec {
  id: string;
  index: number;
  axis: PlateAxis;
  contrast: number;
  polarity: 1 | -1;
  number: number;
  seed: number;
  phase: TestPhase;
}

export interface PlateResult {
  spec: PlateSpec;
  /** Numeric answer submitted by user, or null if "Can't see a number" */
  answer: number | null;
  correct: boolean;
  reactionMs: number;
}

export type SeverityBand = "normal" | "mild" | "moderate" | "severe";

export interface AxisEstimate {
  axis: ConeAxis;
  /** Estimated JND contrast threshold in [0.15, 1.15] (> 1.0 means missed max gamut) */
  threshold: number;
  /** Raw normalized severity in [0, 1] for this axis */
  severity: number;
  trials: number;
  band: SeverityBand;
}

export type CvdClassification =
  | "normal"
  | "protanomaly"
  | "deuteranomaly"
  | "tritanomaly"
  | "mixed";

export interface VisionProfile {
  version: 1;
  createdAt: string;
  classification: CvdClassification;
  /**
   * Calibrated Machado severity vector for the correction shader.
   * Accounts for physiological L/M cross-talk so pure Protan or pure Deutan
   * does not double-apply both red-green matrices.
   */
  severities: CvdSeverities;
  axes: Record<ConeAxis, AxisEstimate>;
  failedPlates: PlateSpec[];
  totalTrials: number;
  controlPassed: boolean;
}

const AXES: readonly ConeAxis[] = ["protan", "deutan", "tritan"];

/** Two-digit numbers with distinct shapes (avoids 11, 00, 01, etc.) */
const PLATE_NUMBERS: readonly number[] = [
  12, 15, 16, 23, 26, 29, 35, 38, 42, 45, 48, 52, 57, 63, 68, 73, 74, 79, 83,
  86, 92, 95, 96,
];

const SCREEN_CONTRAST = 0.42;
const NORMAL_CONFIRM_CONTRAST = 0.28;
const MAX_STAIRCASE_TRIALS = 5;

interface AxisStaircaseState {
  axis: ConeAxis;
  stage: "screen" | "confirm" | "staircase" | "done";
  /** Lower bound of JND (highest contrast missed, or baseline floor) */
  low: number;
  /** Upper bound of JND (lowest contrast passed, or > 1.0 if never passed) */
  high: number;
  passedMax: boolean;
  staircaseSteps: number;
  trials: number;
  nextPolarity: 1 | -1;
}

function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Maps a JND contrast threshold [0.22..1.05] to normalized severity [0..1] */
export function thresholdToSeverity(threshold: number): number {
  const baseline = 0.28;
  const maxSpan = 1.04 - baseline;
  if (threshold <= baseline) return 0;
  return clamp((threshold - baseline) / maxSpan, 0, 1);
}

export function severityToBand(severity: number): SeverityBand {
  if (severity < 0.14) return "normal";
  if (severity < 0.42) return "mild";
  if (severity < 0.72) return "moderate";
  return "severe";
}

export class AdaptiveTestEngine {
  private rng: () => number;
  private axisStates: Record<ConeAxis, AxisStaircaseState>;
  private controlDone = false;
  private controlPassed = true;
  private roundRobinIdx = 0;
  private results: PlateResult[] = [];
  private currentPlate: PlateSpec | null = null;
  private lastNumber = -1;
  private plateCounter = 0;

  constructor(seed = Date.now()) {
    this.rng = createSeededRng(seed);
    this.axisStates = {
      protan: this.initAxis("protan"),
      deutan: this.initAxis("deutan"),
      tritan: this.initAxis("tritan"),
    };
    this.currentPlate = this.buildNextPlate();
  }

  private initAxis(axis: ConeAxis): AxisStaircaseState {
    return {
      axis,
      stage: "screen",
      low: 0.16,
      high: 1.08,
      passedMax: false,
      staircaseSteps: 0,
      trials: 0,
      nextPolarity: this.rng() < 0.5 ? 1 : -1,
    };
  }

  private pickNumber(): number {
    let candidate =
      PLATE_NUMBERS[Math.floor(this.rng() * PLATE_NUMBERS.length)];
    if (candidate === this.lastNumber) {
      candidate =
        PLATE_NUMBERS[
          (PLATE_NUMBERS.indexOf(candidate) + 5) % PLATE_NUMBERS.length
        ];
    }
    this.lastNumber = candidate;
    return candidate;
  }

  private nextSeed(): number {
    return Math.floor(this.rng() * 0x7fffffff) + 1;
  }

  public getCurrentPlate(): PlateSpec | null {
    return this.currentPlate;
  }

  public getResults(): readonly PlateResult[] {
    return this.results;
  }

  public isComplete(): boolean {
    return this.currentPlate === null;
  }

  /** Estimated progress in [0, 1] for the progress bar */
  public getProgress(): { completed: number; estimatedTotal: number; fraction: number } {
    const completed = this.results.length;
    let remaining = this.controlDone ? 0 : 1;
    for (const axis of AXES) {
      const st = this.axisStates[axis];
      if (st.stage === "screen") remaining += 2;
      else if (st.stage === "confirm") remaining += 1;
      else if (st.stage === "staircase") {
        remaining += Math.max(1, MAX_STAIRCASE_TRIALS - st.staircaseSteps);
      }
    }
    const estimatedTotal = Math.max(1, completed + remaining);
    return {
      completed,
      estimatedTotal,
      fraction: clamp(completed / estimatedTotal, 0, 1),
    };
  }

  /** Submits the user's answer for the current plate and advances the test */
  public submitAnswer(answer: number | null, reactionMs = 0): PlateResult | null {
    const plate = this.currentPlate;
    if (!plate) return null;

    const correct = answer !== null && answer === plate.number;
    const result: PlateResult = { spec: plate, answer, correct, reactionMs };
    this.results.push(result);

    if (plate.axis === "control") {
      this.controlDone = true;
      this.controlPassed = correct;
    } else {
      this.updateAxisState(plate.axis, plate.contrast, correct);
    }

    this.currentPlate = this.buildNextPlate();
    return result;
  }

  private updateAxisState(axis: ConeAxis, contrast: number, correct: boolean): void {
    const st = this.axisStates[axis];
    st.trials += 1;
    st.nextPolarity = st.nextPolarity === 1 ? -1 : 1;

    if (st.stage === "screen") {
      if (correct) {
        st.high = Math.min(st.high, contrast);
        st.passedMax = true;
        st.stage = "confirm";
      } else {
        st.low = Math.max(st.low, contrast);
        st.stage = "staircase";
      }
      return;
    }

    if (st.stage === "confirm") {
      if (correct) {
        // Passed both 0.42 and 0.28 -> cleanly normal on this axis
        st.high = Math.min(st.high, contrast);
        st.low = 0.16;
        st.stage = "done";
      } else {
        // Passed 0.42 but missed 0.28 -> narrow mild threshold in [0.28, 0.42]
        st.low = Math.max(st.low, contrast);
        st.stage = "staircase";
        // Only need 2 refinement steps for a narrow [0.28, 0.42] bracket
        st.staircaseSteps = MAX_STAIRCASE_TRIALS - 2;
      }
      return;
    }

    if (st.stage === "staircase") {
      st.staircaseSteps += 1;
      if (correct) {
        st.high = Math.min(st.high, contrast);
        st.passedMax = true;
      } else {
        st.low = Math.max(st.low, contrast);
      }

      const bracket = st.high - st.low;
      // Stop early if bracket is tight or if user failed full gamut contrast
      if (
        st.staircaseSteps >= MAX_STAIRCASE_TRIALS ||
        bracket <= 0.05 ||
        (!correct && contrast >= 0.99)
      ) {
        st.stage = "done";
      }
    }
  }

  private buildNextPlate(): PlateSpec | null {
    if (!this.controlDone) {
      this.plateCounter += 1;
      return {
        id: `plate-${this.plateCounter}`,
        index: this.plateCounter,
        axis: "control",
        contrast: 1,
        polarity: 1,
        number: this.pickNumber(),
        seed: this.nextSeed(),
        phase: "control",
      };
    }

    // Round-robin across unfinished axes so plates interleave naturally
    for (let offset = 0; offset < AXES.length; offset++) {
      const idx = (this.roundRobinIdx + offset) % AXES.length;
      const axis = AXES[idx];
      const st = this.axisStates[axis];
      if (st.stage === "done") continue;

      this.roundRobinIdx = (idx + 1) % AXES.length;
      this.plateCounter += 1;

      let contrast: number;
      if (st.stage === "screen") {
        contrast = SCREEN_CONTRAST;
      } else if (st.stage === "confirm") {
        contrast = NORMAL_CONFIRM_CONTRAST;
      } else {
        // First staircase step after missing 0.42 jumps to 0.72 (or 1.0 if 0.72 is missed)
        if (!st.passedMax && st.low >= 0.7) {
          contrast = 1.0;
        } else {
          contrast = clamp((st.low + Math.min(1.0, st.high)) * 0.5, 0.16, 1.0);
        }
      }

      return {
        id: `plate-${this.plateCounter}`,
        index: this.plateCounter,
        axis,
        contrast: Math.round(contrast * 1000) / 1000,
        polarity: st.nextPolarity,
        number: this.pickNumber(),
        seed: this.nextSeed(),
        phase: st.stage,
      };
    }

    return null;
  }

  /** Builds the final calibrated VisionProfile once testing is complete (or partial) */
  public buildProfile(): VisionProfile {
    const axes = {} as Record<ConeAxis, AxisEstimate>;
    for (const axis of AXES) {
      const st = this.axisStates[axis];
      const threshold =
        !st.passedMax && st.low >= 0.98
          ? 1.06
          : clamp((st.low + st.high) * 0.5, 0.16, 1.06);
      const severity = thresholdToSeverity(threshold);
      axes[axis] = {
        axis,
        threshold: Math.round(threshold * 1000) / 1000,
        severity: Math.round(severity * 1000) / 1000,
        trials: st.trials,
        band: severityToBand(severity),
      };
    }

    const rawP = axes.protan.severity;
    const rawD = axes.deutan.severity;
    const rawT = axes.tritan.severity;

    // Account for physiological L/M cross-talk:
    // Both protanomaly and deuteranomaly partially raise the sibling red-green axis,
    // with the true deficient cone showing the higher threshold.
    let effP = rawP;
    let effD = rawD;
    const effT = rawT;

    if (rawP >= 0.14 && rawD >= 0.14) {
      if (rawP > rawD * 1.12) {
        effD = Math.max(0, rawD - rawP * 0.65);
      } else if (rawD > rawP * 1.12) {
        effP = Math.max(0, rawP - rawD * 0.65);
      } else {
        // Near-tie on R-G axes: keep dominant slightly higher and damp secondary
        if (rawP >= rawD) {
          effD = rawD * 0.35;
        } else {
          effP = rawP * 0.35;
        }
      }
    }

    const severities: CvdSeverities = {
      protan: Math.round(clamp(effP, 0, 1) * 1000) / 1000,
      deutan: Math.round(clamp(effD, 0, 1) * 1000) / 1000,
      tritan: Math.round(clamp(effT, 0, 1) * 1000) / 1000,
    };

    const classification = classifySeverities(severities);

    // Collect failed chromatic plates (preferring the most diagnostic highest-contrast misses)
    const failedPlates = this.results
      .filter((r) => !r.correct && r.spec.axis !== "control")
      .map((r) => r.spec)
      .sort((a, b) => b.contrast - a.contrast)
      .slice(0, 6);

    return {
      version: 1,
      createdAt: new Date().toISOString(),
      classification,
      severities,
      axes,
      failedPlates,
      totalTrials: this.results.length,
      controlPassed: this.controlPassed,
    };
  }
}

export function classifySeverities(s: CvdSeverities): CvdClassification {
  const entries: Array<[ConeAxis, number]> = [
    ["protan", s.protan],
    ["deutan", s.deutan],
    ["tritan", s.tritan],
  ];
  entries.sort((a, b) => b[1] - a[1]);
  const [topAxis, topVal] = entries[0];
  const secondVal = entries[1][1];

  if (topVal < 0.14) return "normal";
  if (secondVal >= 0.35 && secondVal >= topVal * 0.65) return "mixed";
  if (topAxis === "protan") return "protanomaly";
  if (topAxis === "deutan") return "deuteranomaly";
  return "tritanomaly";
}

export function createPresetProfile(
  preset: "protanomaly" | "deuteranomaly" | "tritanomaly" | "severe-deutan",
): VisionProfile {
  const map: Record<typeof preset, CvdSeverities> = {
    protanomaly: { protan: 0.58, deutan: 0, tritan: 0 },
    deuteranomaly: { protan: 0, deutan: 0.62, tritan: 0 },
    tritanomaly: { protan: 0, deutan: 0, tritan: 0.6 },
    "severe-deutan": { protan: 0, deutan: 0.92, tritan: 0 },
  };
  const severities = map[preset];
  const mkAxis = (axis: ConeAxis, sev: number): AxisEstimate => ({
    axis,
    severity: sev,
    threshold: Math.round((0.28 + sev * 0.76) * 1000) / 1000,
    trials: 0,
    band: severityToBand(sev),
  });
  const dominantAxis: ConeAxis =
    severities.protan >= severities.deutan &&
    severities.protan >= severities.tritan
      ? "protan"
      : severities.deutan >= severities.tritan
        ? "deutan"
        : "tritan";

  return {
    version: 1,
    createdAt: new Date().toISOString(),
    classification: classifySeverities(severities),
    severities,
    axes: {
      protan: mkAxis("protan", severities.protan),
      deutan: mkAxis("deutan", severities.deutan),
      tritan: mkAxis("tritan", severities.tritan),
    },
    failedPlates: [
      {
        id: "preset-1",
        index: 1,
        axis: dominantAxis,
        contrast: 0.55,
        polarity: 1,
        number: 74,
        seed: 7401,
        phase: "staircase",
      },
      {
        id: "preset-2",
        index: 2,
        axis: dominantAxis,
        contrast: 0.78,
        polarity: -1,
        number: 29,
        seed: 2902,
        phase: "staircase",
      },
    ],
    totalTrials: 0,
    controlPassed: true,
  };
}

/** Validates and parses a JSON string into a VisionProfile */
export function parseVisionProfileJson(jsonText: string): VisionProfile {
  const parsed: unknown = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid profile JSON: expected an object.");
  }
  const obj = parsed as Record<string, unknown>;
  const sev = obj.severities as Record<string, unknown> | undefined;
  if (
    !sev ||
    typeof sev.protan !== "number" ||
    typeof sev.deutan !== "number" ||
    typeof sev.tritan !== "number"
  ) {
    throw new Error("Invalid profile JSON: missing numeric severities.");
  }

  const severities: CvdSeverities = {
    protan: clamp(sev.protan, 0, 1),
    deutan: clamp(sev.deutan, 0, 1),
    tritan: clamp(sev.tritan, 0, 1),
  };

  const mkFallbackAxis = (axis: ConeAxis, s: number): AxisEstimate => ({
    axis,
    severity: s,
    threshold: Math.round((0.28 + s * 0.76) * 1000) / 1000,
    trials: 0,
    band: severityToBand(s),
  });

  const rawAxes = obj.axes as Partial<Record<ConeAxis, AxisEstimate>> | undefined;

  return {
    version: 1,
    createdAt:
      typeof obj.createdAt === "string"
        ? obj.createdAt
        : new Date().toISOString(),
    classification: classifySeverities(severities),
    severities,
    axes: {
      protan: rawAxes?.protan ?? mkFallbackAxis("protan", severities.protan),
      deutan: rawAxes?.deutan ?? mkFallbackAxis("deutan", severities.deutan),
      tritan: rawAxes?.tritan ?? mkFallbackAxis("tritan", severities.tritan),
    },
    failedPlates: Array.isArray(obj.failedPlates)
      ? (obj.failedPlates as PlateSpec[])
      : [],
    totalTrials: typeof obj.totalTrials === "number" ? obj.totalTrials : 0,
    controlPassed:
      typeof obj.controlPassed === "boolean" ? obj.controlPassed : true,
  };
}
