// Prepaid smart-meter firmware emulator. Port of edge/neverdark_edge/firmware.py.
// The meter, not the server, enforces the lifeline: a cap below 250 W is rejected.

import { verify } from "./crypto.js";

export const LIFELINE_W = 250;
export const MAX_WINDOW_MIN = 240;
export const TURN_MAX_MIN = 15;
export const TURN_GAP_MIN = 60;

export class MeterFirmware {
  constructor(meterId, floorW, edgePubJwk, medical = false) {
    Object.assign(this, { meterId, floorW, edgePubJwk, medical });
    this.capW = null; this.capUntil = null; this.turnUntil = null; this.lastTurnStart = null;
    this.lastSeq = -1; this.log = [];
  }

  // sigValid may be passed in when one broadcast is checked once for many emulated meters
  async receive(cmd, sig, nowMin, sigValid = null) {
    const reason = await this.check(cmd, sig, nowMin, sigValid);
    if (reason !== "ACCEPTED") { this.log.push({ t: nowMin, seq: cmd.seq, result: reason }); return [false, reason]; }
    this.lastSeq = cmd.seq;
    if (cmd.type === "rotation_turn") {
      this.turnUntil = cmd.until_min; this.lastTurnStart = nowMin;
      this.log.push({ t: nowMin, seq: cmd.seq, result: "TURN_STARTED" });
      return [true, "TURN_STARTED"];
    }
    let result;
    if (cmd.cap_w === null) { this.capW = null; this.capUntil = null; result = "RELEASED"; }
    else {
      this.capW = Math.max(cmd.cap_w, this.floorW); this.capUntil = cmd.until_min;
      result = this.capW === cmd.cap_w ? "ACCEPTED" : "RAISED_TO_FLOOR";
    }
    this.log.push({ t: nowMin, seq: cmd.seq, result, cap_w: this.capW });
    return [true, result];
  }

  async check(cmd, sig, nowMin, sigValid) {
    if (cmd.type !== "group_cap" && cmd.type !== "rotation_turn") return "REJECTED_TYPE";
    const ok = sigValid ?? await verify(this.edgePubJwk, cmd, sig);
    if (!ok) return "REJECTED_SIGNATURE";
    if (cmd.seq <= this.lastSeq) return "REJECTED_REPLAY";
    if (cmd.type === "rotation_turn") {
      if (!(cmd.meters || []).includes(this.meterId)) return "REJECTED_NOT_ADDRESSED";
      if (this.medical) return "REJECTED_MEDICAL_PRIORITY";
      if (cmd.until_min - nowMin > TURN_MAX_MIN) return "REJECTED_TURN_TOO_LONG";
      if (this.lastTurnStart !== null && nowMin - this.lastTurnStart < TURN_GAP_MIN) return "REJECTED_TURN_TOO_SOON";
      return "ACCEPTED";
    }
    if (cmd.cap_w !== null && cmd.cap_w !== undefined) {
      if (cmd.cap_w < LIFELINE_W) return "REJECTED_BELOW_LIFELINE";
      if (cmd.until_min - Math.max(cmd.from_min, nowMin) > MAX_WINDOW_MIN) return "REJECTED_WINDOW";
      if (cmd.until_min <= nowMin) return "REJECTED_EXPIRED";
    }
    return "ACCEPTED";
  }

  effectiveCapW(nowMin) {
    if (this.capW !== null && this.capUntil !== null && nowMin >= this.capUntil) { this.capW = null; this.capUntil = null; }
    return this.capW;
  }

  servedKw(demandKw, nowMin) {
    if (this.turnUntil !== null) {
      if (nowMin < this.turnUntil) return 0;
      this.turnUntil = null;
    }
    const cap = this.effectiveCapW(nowMin);
    return cap === null ? demandKw : Math.min(demandKw, cap / 1000);
  }
}
