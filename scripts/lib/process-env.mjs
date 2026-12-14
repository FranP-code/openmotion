/** Environment registry for repository scripts. Every member reads the process at call time. */
export const scriptEnv = {
  /** @returns {string | undefined} */
  githubStepSummary: () => process.env.GITHUB_STEP_SUMMARY,
};
