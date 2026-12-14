import { classifyAuthFailure, type MotionAuthFailure } from "./sessionIntents";

type MotionApiError = Error & {
  status?: number;
  code?: string;
  errorCode?: string;
  sessionExpired?: boolean;
  authRecovery?: MotionAuthFailure;
};

export function motionApiError(status: number, data: Record<string, unknown>): MotionApiError {
  const message = typeof data.error === "string" ? data.error : "Workspace connection failed";
  const error = new Error(message) as MotionApiError;
  error.status = status;
  if (typeof data.code === "string") error.code = data.code;
  if (typeof data.errorCode === "string") error.errorCode = data.errorCode;
  if (typeof data.sessionExpired === "boolean") error.sessionExpired = data.sessionExpired;
  const authRecovery = classifyAuthFailure(status, data, message);
  if (authRecovery) error.authRecovery = authRecovery;
  return error;
}
