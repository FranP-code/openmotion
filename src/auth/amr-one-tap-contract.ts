import type { OneTapUpstreamFailureReason } from "../../shared/one-tap-diagnostics.ts";
import { type DesktopHandoffPlanTier } from "../../shared/desktop-auth-handoff.ts";

export type OneTapPlanTier = DesktopHandoffPlanTier;

export interface AmrOneTapChallengeRequest {
  readonly expectedOrigin: string;
  readonly surface: "motion_web";
  readonly attemptId: string;
  readonly browserBindingHash: string;
}

export interface AmrOneTapChallengeResponse {
  readonly challengeId: string;
  readonly nonce: string;
  readonly clientId: string;
  readonly expiresAt: string;
}

export interface AmrOneTapAttribution {
  readonly utmSource?: string;
  readonly utmMedium?: string;
  readonly utmCampaign?: string;
  readonly utmContent?: string;
  readonly utmTerm?: string;
  readonly utmId?: string;
  readonly gclid?: string;
  readonly gbraid?: string;
  readonly wbraid?: string;
  readonly dclid?: string;
  readonly gadSource?: string;
  readonly gadCampaignid?: string;
  readonly gadsAdgroupId?: string;
  readonly gadsCreativeId?: string;
  readonly gadsKeyword?: string;
  readonly msclkid?: string;
  readonly fbclid?: string;
  readonly ttclid?: string;
  readonly twclid?: string;
  readonly liFatId?: string;
  readonly _gl?: string;
  readonly referringDomain?: string;
  readonly landingPath?: string;
  readonly odEntry?: Record<string, unknown>;
}

export interface AmrOneTapExchangeRequest {
  readonly challengeId: string;
  readonly idToken: string;
  readonly expectedOrigin: string;
  readonly surface: "motion_web";
  readonly browserBindingHash: string;
  readonly attribution?: AmrOneTapAttribution;
  readonly referralCode?: string;
}

export interface AmrOneTapExchangeResponse {
  readonly ok: true;
  readonly authUserId: string;
  readonly appUserId: string;
  readonly email: string | null;
  readonly name: string | null;
  readonly image: string | null;
  readonly isNewUser: boolean;
  readonly planTier: OneTapPlanTier;
  readonly sessionProof?: string;
  readonly sessionProofExpiresAt?: string;
}

export interface AmrOneTapHandoffTicketRequest {
  readonly authUserId: string;
  readonly appUserId: string;
  readonly sessionProof: string;
  readonly targetPath?: string;
}

export interface AmrOneTapHandoffTicketResponse {
  readonly ticket: string;
  readonly handoffUrl: string;
  readonly expiresAt: string;
}

export type AmrOneTapErrorStatus = 400 | 401 | 403 | 404 | 409 | 503;

export class AmrOneTapError extends Error {
  readonly status: AmrOneTapErrorStatus;
  readonly code: string;
  readonly reason?: OneTapUpstreamFailureReason;
  readonly upstreamStatus?: number;

  constructor(
    status: AmrOneTapErrorStatus,
    code: string,
    message: string,
    cause?: unknown,
    reason?: OneTapUpstreamFailureReason,
    upstreamStatus?: number,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "AmrOneTapError";
    this.status = status;
    this.code = code;
    this.reason = reason;
    this.upstreamStatus = upstreamStatus;
  }

  toJSON(): { code: string; error: string; message: string } {
    return {
      code: this.code,
      error: this.message,
      message: this.message,
    };
  }
}

export function isAmrOneTapError(error: unknown): error is AmrOneTapError {
  return error instanceof AmrOneTapError;
}
