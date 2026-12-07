import { Octokit } from '@octokit/rest';

export type UnboxPromise<T> = T extends Promise<infer U> ? U : T;

export type GhRunners = UnboxPromise<ReturnType<Octokit['actions']['listSelfHostedRunnersForRepo']>>['data']['runners'];

export class githubCache {
  static clients: Map<string, Octokit> = new Map();
  static runners: Map<string, GhRunners> = new Map();
  // One listing per owner per invocation, keyed by GitHub runner ID. `null`
  // records a failed listing so the rest of the run uses per-runner lookups
  // without retrying the listing for every runner.
  static runnerStates: Map<string, Map<number, GhRunners[number]> | null> = new Map();

  public static reset(): void {
    githubCache.clients.clear();
    githubCache.runners.clear();
    githubCache.runnerStates.clear();
  }
}
