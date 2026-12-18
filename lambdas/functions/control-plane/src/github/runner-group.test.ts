import type { Octokit } from '@octokit/rest';
import { RequestError } from '@octokit/request-error';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createOrgRunnerPager, listOrgRunners } from './runner-group';

const GROUP_ROUTE = 'GET /orgs/{org}/actions/runner-groups/{runner_group_id}/runners';

const mockClient = {
  paginate: vi.fn(),
  request: vi.fn(),
  actions: {
    listSelfHostedRunnersForOrg: vi.fn(),
  },
};
const client = mockClient as unknown as Octokit;

function httpError(status: number): RequestError {
  return new RequestError('GitHub error', status, {
    request: { method: 'GET', url: 'https://api.github.com/test', headers: {} },
  });
}

const groupRunners = [{ id: 1, name: 'group-runner', busy: false, status: 'online' }];
const orgRunners = [...groupRunners, { id: 2, name: 'other-group-runner', busy: false, status: 'online' }];

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.RUNNER_GROUP_ID;
});

afterEach(() => {
  delete process.env.RUNNER_GROUP_ID;
});

describe('listOrgRunners', () => {
  it('lists the runners of the whole organization when no runner group is configured', async () => {
    mockClient.paginate.mockResolvedValueOnce(orgRunners);

    await expect(listOrgRunners(client, 'acme')).resolves.toEqual(orgRunners);

    expect(mockClient.paginate).toHaveBeenCalledTimes(1);
    expect(mockClient.paginate).toHaveBeenCalledWith(mockClient.actions.listSelfHostedRunnersForOrg, {
      org: 'acme',
      per_page: 100,
    });
  });

  it('lists only the runners of the configured runner group', async () => {
    process.env.RUNNER_GROUP_ID = '26';
    mockClient.paginate.mockResolvedValueOnce(groupRunners);

    await expect(listOrgRunners(client, 'acme')).resolves.toEqual(groupRunners);

    expect(mockClient.paginate).toHaveBeenCalledTimes(1);
    expect(mockClient.paginate).toHaveBeenCalledWith(GROUP_ROUTE, { org: 'acme', runner_group_id: 26, per_page: 100 });
  });

  it.each([404, 403])('lists the whole organization when the runner group returns %s', async (status) => {
    process.env.RUNNER_GROUP_ID = '26';
    mockClient.paginate.mockRejectedValueOnce(httpError(status)).mockResolvedValueOnce(orgRunners);

    await expect(listOrgRunners(client, 'acme')).resolves.toEqual(orgRunners);

    expect(mockClient.paginate).toHaveBeenLastCalledWith(mockClient.actions.listSelfHostedRunnersForOrg, {
      org: 'acme',
      per_page: 100,
    });
  });

  it('throws other runner group errors instead of falling back', async () => {
    process.env.RUNNER_GROUP_ID = '26';
    mockClient.paginate.mockRejectedValueOnce(httpError(500));

    await expect(listOrgRunners(client, 'acme')).rejects.toThrow('GitHub error');

    expect(mockClient.paginate).toHaveBeenCalledTimes(1);
  });

  it.each(['abc', '0', '-3', '1.5'])('ignores the invalid runner group id %s', async (value) => {
    process.env.RUNNER_GROUP_ID = value;
    mockClient.paginate.mockResolvedValueOnce(orgRunners);

    await listOrgRunners(client, 'acme');

    expect(mockClient.paginate).toHaveBeenCalledWith(mockClient.actions.listSelfHostedRunnersForOrg, {
      org: 'acme',
      per_page: 100,
    });
  });
});

describe('createOrgRunnerPager', () => {
  it('lists pages of the whole organization when no runner group is configured', async () => {
    mockClient.actions.listSelfHostedRunnersForOrg.mockResolvedValueOnce({ data: { runners: orgRunners } });

    await expect(createOrgRunnerPager(client, 'acme')(2)).resolves.toEqual(orgRunners);

    expect(mockClient.actions.listSelfHostedRunnersForOrg).toHaveBeenCalledWith({
      org: 'acme',
      per_page: 100,
      page: 2,
    });
    expect(mockClient.request).not.toHaveBeenCalled();
  });

  it('lists pages of the configured runner group', async () => {
    process.env.RUNNER_GROUP_ID = '26';
    mockClient.request.mockResolvedValueOnce({ data: { runners: groupRunners } });

    await expect(createOrgRunnerPager(client, 'acme')(1)).resolves.toEqual(groupRunners);

    expect(mockClient.request).toHaveBeenCalledWith(GROUP_ROUTE, {
      org: 'acme',
      runner_group_id: 26,
      per_page: 100,
      page: 1,
    });
    expect(mockClient.actions.listSelfHostedRunnersForOrg).not.toHaveBeenCalled();
  });

  it('switches every page to the organization when the runner group is unavailable on the first page', async () => {
    process.env.RUNNER_GROUP_ID = '26';
    mockClient.request.mockRejectedValueOnce(httpError(404));
    mockClient.actions.listSelfHostedRunnersForOrg
      .mockResolvedValueOnce({ data: { runners: orgRunners } })
      .mockResolvedValueOnce({ data: { runners: [] } });
    const listPage = createOrgRunnerPager(client, 'acme');

    await expect(listPage(1)).resolves.toEqual(orgRunners);
    await expect(listPage(2)).resolves.toEqual([]);

    expect(mockClient.request).toHaveBeenCalledTimes(1);
    expect(mockClient.actions.listSelfHostedRunnersForOrg).toHaveBeenLastCalledWith({
      org: 'acme',
      per_page: 100,
      page: 2,
    });
  });

  it('throws when the runner group fails after the first page, so a partial listing is never used', async () => {
    process.env.RUNNER_GROUP_ID = '26';
    mockClient.request
      .mockResolvedValueOnce({ data: { runners: Array.from({ length: 100 }, (_, id) => ({ id })) } })
      .mockRejectedValueOnce(httpError(404));
    const listPage = createOrgRunnerPager(client, 'acme');

    await listPage(1);
    await expect(listPage(2)).rejects.toThrow('GitHub error');

    expect(mockClient.actions.listSelfHostedRunnersForOrg).not.toHaveBeenCalled();
  });

  it('throws other runner group errors on the first page', async () => {
    process.env.RUNNER_GROUP_ID = '26';
    mockClient.request.mockRejectedValueOnce(httpError(502));

    await expect(createOrgRunnerPager(client, 'acme')(1)).rejects.toThrow('GitHub error');

    expect(mockClient.actions.listSelfHostedRunnersForOrg).not.toHaveBeenCalled();
  });
});
