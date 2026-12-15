import {
  isGatewayPause,
  mountedServiceSession,
  serviceFailureCode,
} from "./runtime/diagnosticRequests";
import { classifyAuthFailure, type MotionAuthFailure } from "./sessionIntents";

type MotionApiError = Error & {
  status?: number;
  code?: string;
  serviceCode?: string;
  gatewayPause?: boolean;
  errorCode?: string;
  sessionExpired?: boolean;
  authRecovery?: MotionAuthFailure;
};

export function motionApiError(status: number, data: Record<string, unknown>): MotionApiError {
  const message = typeof data.error === "string" ? data.error : "Workspace connection failed";
  const error = new Error(message) as MotionApiError;
  error.status = status;
  if (mountedServiceSession()) {
    error.serviceCode = serviceFailureCode(data);
    error.gatewayPause = isGatewayPause(status, data.state);
  }
  if (typeof data.code === "string") error.code = data.code;
  if (typeof data.errorCode === "string") error.errorCode = data.errorCode;
  if (typeof data.sessionExpired === "boolean") error.sessionExpired = data.sessionExpired;
  const authRecovery = classifyAuthFailure(status, data, message);
  if (authRecovery) error.authRecovery = authRecovery;
  return error;
}

export function pendingAuthFailure(err: unknown) {
  const error = err as MotionApiError;
  if (error.status !== 401) return;
  if (mountedServiceSession()) return { status: 401, code: error.serviceCode };
  if (error.errorCode === "auth_required" || error.code === "UNAUTHORIZED") {
    return { status: 401, code: "auth_required", message: error.message };
  }
}
