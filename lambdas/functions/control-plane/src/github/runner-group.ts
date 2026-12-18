import type { Octokit } from '@octokit/rest';
import { createChildLogger } from '@aws-github-runner/aws-powertools-util';

import type { GhRunners } from '../scale-runners/cache';

const logger = createChildLogger('runner-group');

const RUNNERS_IN_GROUP_ROUTE = 'GET /orgs/{org}/actions/runner-groups/{runner_group_id}/runners';

function configuredRunnerGroupId(): number | undefined {
  const raw = process.env.RUNNER_GROUP_ID;
  if (!raw) return undefined;
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) {
    logger.warn(`Ignoring RUNNER_GROUP_ID '${raw}', it is not a runner group id`);
    return undefined;
  }
  return id;
}

// A group GitHub cannot show must not hide runners: the caller lists the whole organization instead.
function isGroupUnavailable(error: unknown): boolean {
  const status = (error as { status?: number }).status;
  return status === 404 || status === 403;
}

function warnGroupUnavailable(org: string, groupId: number, error: unknown): void {
  logger.warn(
    `Runner group ${groupId} cannot be listed in ${org} (HTTP ${(error as { status?: number }).status}), ` +
      'listing the runners of the whole organization instead. Check RUNNER_GROUP_ID.',
  );
}

/**
 * Lists the self-hosted runners of an organization, only those of the runner group RUNNER_GROUP_ID when it is set,
 * so lambdas sharing an organization do not page through each other's runners.
 */
export async function listOrgRunners(client: Octokit, org: string): Promise<GhRunners> {
  const groupId = configuredRunnerGroupId();
  if (groupId !== undefined) {
    try {
      return (await client.paginate(RUNNERS_IN_GROUP_ROUTE, {
        org,
        runner_group_id: groupId,
        per_page: 100,
      })) as GhRunners;
    } catch (error) {
      if (!isGroupUnavailable(error)) throw error;
      warnGroupUnavailable(org, groupId, error);
    }
  }
  return client.paginate(client.actions.listSelfHostedRunnersForOrg, { org, per_page: 100 });
}

/**
 * Returns a function listing one page of 100 runners at a time, with the same runner group scoping as
 * `listOrgRunners`. A group unavailable on the first page switches every page to the organization; later
 * failures are thrown, so a partial listing never passes for a complete one.
 */
export function createOrgRunnerPager(client: Octokit, org: string): (page: number) => Promise<GhRunners> {
  let groupId = configuredRunnerGroupId();
  return async (page) => {
    if (groupId !== undefined) {
      try {
        const response = await client.request(RUNNERS_IN_GROUP_ROUTE, {
          org,
          runner_group_id: groupId,
          per_page: 100,
          page,
        });
        return response.data.runners as GhRunners;
      } catch (error) {
        if (page > 1 || !isGroupUnavailable(error)) throw error;
        warnGroupUnavailable(org, groupId, error);
        groupId = undefined;
      }
    }
    return (await client.actions.listSelfHostedRunnersForOrg({ org, per_page: 100, page })).data.runners;
  };
}
