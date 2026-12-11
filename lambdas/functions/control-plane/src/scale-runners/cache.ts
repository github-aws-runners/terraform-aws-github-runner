import { Octokit } from '@octokit/rest';

export type UnboxPromise<T> = T extends Promise<infer U> ? U : T;

export type GhRunners = UnboxPromise<ReturnType<Octokit['actions']['listSelfHostedRunnersForRepo']>>['data']['runners'];

export class githubCache {
  static clients: Map<string, Octokit> = new Map();
  static runners: Map<string, GhRunners> = new Map();
  // The latest runner listing per owner, keyed by GitHub runner ID, and when it
  // was requested. `states: null` records a failed listing so runners use
  // per-runner lookups without retrying the listing for every runner.
  static runnerStates: Map<string, { states: Map<number, GhRunners[number]> | null; listedAt: number }> = new Map();

  public static reset(): void {
    githubCache.clients.clear();
    githubCache.runners.clear();
    githubCache.runnerStates.clear();
  }
}
