/** Environment registry for the desktop main process. Every member reads the process at call time. */
export const desktopEnv = {
  releaseChannel: (): string | undefined => process.env.MOTION_DESKTOP_CHANNEL,
};
