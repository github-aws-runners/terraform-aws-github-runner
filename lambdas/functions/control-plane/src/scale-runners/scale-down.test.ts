import type { Octokit } from '@octokit/rest';
import { RequestError } from '@octokit/request-error';
import moment from 'moment';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultComputeProvider } from '@aws-github-runner/compute-providers/provider-types';

import { controlPlaneProviderRegistry } from '../control-plane-providers';
import * as ghAuth from '../github/auth';
import * as scaleDownConfig from './scale-down-config';
import { githubCache } from './cache';
import {
  RUNNER_LISTING_MAX_AGE_MS,
  TERMINATION_LISTING_MAX_AGE_MS,
  newestFirstStrategy,
  oldestFirstStrategy,
  scaleDown,
} from './scale-down';
import type { RunnerInfo, RunnerType, ScaleDownComputeProvider } from './types';

const scaleLogs = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));
vi.mock('@aws-github-runner/aws-powertools-util', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aws-github-runner/aws-powertools-util')>();
  return {
    ...actual,
    createChildLogger: (name: string) => {
      const child = actual.createChildLogger(name);
      if (name === 'scale-down') {
        vi.spyOn(child, 'info').mockImplementation(scaleLogs.info);
        vi.spyOn(child, 'error').mockImplementation(scaleLogs.error);
      }
      return child;
    },
  };
});

vi.mock('../github/auth', () => ({
  createGithubAppAuth: vi.fn(),
  createGithubInstallationAuth: vi.fn(),
  createOctokitClient: vi.fn(),
  getStoredInstallationId: vi.fn().mockResolvedValue(undefined),
}));

const mockOctokit = {
  hook: { wrap: vi.fn() },
  apps: {
    getOrgInstallation: vi.fn(),
    getRepoInstallation: vi.fn(),
  },
  actions: {
    listSelfHostedRunnersForRepo: vi.fn(),
    listSelfHostedRunnersForOrg: vi.fn(),
    deleteSelfHostedRunnerFromOrg: vi.fn(),
    deleteSelfHostedRunnerFromRepo: vi.fn(),
    getSelfHostedRunnerForOrg: vi.fn(),
    getSelfHostedRunnerForRepo: vi.fn(),
  },
  paginate: vi.fn(),
};

const mockComputeProvider = {
  list: vi.fn(),
  setGitHubRunnerId: vi.fn(),
  bootTimeExceeded: vi.fn(),
  markOrphan: vi.fn(),
  unmarkOrphan: vi.fn(),
  markIdle: vi.fn(),
  unmarkIdle: vi.fn(),
  terminate: vi.fn(),
} satisfies Omit<ScaleDownComputeProvider, 'type'>;

const mockedResolveCapability = vi.spyOn(controlPlaneProviderRegistry, 'capability');
const mockedAppAuth = vi.mocked(ghAuth.createGithubAppAuth);
const mockedInstallationAuth = vi.mocked(ghAuth.createGithubInstallationAuth);
const mockCreateClient = vi.mocked(ghAuth.createOctokitClient);
const mockListRunners = vi.mocked(mockComputeProvider.list);
const mockBootTimeExceeded = vi.mocked(mockComputeProvider.bootTimeExceeded);
const mockMarkOrphan = vi.mocked(mockComputeProvider.markOrphan);
const mockUnmarkOrphan = vi.mocked(mockComputeProvider.unmarkOrphan);
const mockMarkIdle = vi.mocked(mockComputeProvider.markIdle);
const mockUnmarkIdle = vi.mocked(mockComputeProvider.unmarkIdle);
const mockTerminateRunners = vi.mocked(mockComputeProvider.terminate);

const cleanEnv = process.env;

const ENVIRONMENT = 'unit-test-environment';
const MINIMUM_TIME_RUNNING_IN_MINUTES = 30;
const MINIMUM_BOOT_TIME = 5;
const TEST_DATA = {
  repositoryName: 'hello-world',
  repositoryOwner: 'Codertocat',
};

interface RunnerTestItem extends RunnerInfo {
  registered: boolean;
  orphan: boolean;
  shouldBeTerminated: boolean;
}

describe('When runners are sorted', () => {
  const runners: RunnerInfo[] = [
    {
      id: '1',
      launchTime: moment(new Date()).subtract(1, 'minute').toDate(),
      owner: 'owner',
      type: 'Org',
    },
    {
      id: '3',
      launchTime: moment(new Date()).subtract(3, 'minute').toDate(),
      owner: 'owner',
      type: 'Org',
    },
    {
      id: '2',
      launchTime: moment(new Date()).subtract(2, 'minute').toDate(),
      owner: 'owner',
      type: 'Org',
    },
    {
      id: '0',
      launchTime: moment(new Date()).subtract(0, 'minute').toDate(),
      owner: 'owner',
      type: 'Org',
    },
  ];

  it('Should sort runners descending for eviction strategy oldest first te keep the youngest.', () => {
    runners.sort(oldestFirstStrategy);
    expect(runners[0].id).toEqual('0');
    expect(runners[1].id).toEqual('1');
    expect(runners[2].id).toEqual('2');
    expect(runners[3].id).toEqual('3');
  });

  it('Should sort runners ascending for eviction strategy newest first te keep oldest.', () => {
    runners.sort(newestFirstStrategy);
    expect(runners[0].id).toEqual('3');
    expect(runners[1].id).toEqual('2');
    expect(runners[2].id).toEqual('1');
    expect(runners[3].id).toEqual('0');
  });

  it('Should sort runners with equal launch time.', () => {
    const runnersTest = [...runners];
    const same = moment(new Date()).subtract(4, 'minute').toDate();
    runnersTest.push({
      id: '4',
      launchTime: same,
      owner: 'owner',
      type: 'Org',
    });
    runnersTest.push({
      id: '5',
      launchTime: same,
      owner: 'owner',
      type: 'Org',
    });
    runnersTest.sort(oldestFirstStrategy);
    expect(runnersTest[3].launchTime).not.toEqual(same);
    expect(runnersTest[4].launchTime).toEqual(same);
    expect(runnersTest[5].launchTime).toEqual(same);

    runnersTest.sort(newestFirstStrategy);
    expect(runnersTest[3].launchTime).not.toEqual(same);
    expect(runnersTest[1].launchTime).toEqual(same);
    expect(runnersTest[0].launchTime).toEqual(same);
  });

  it('Should sort runners even when launch time is undefined.', () => {
    const runnersTest = [
      {
        id: '0',
        launchTime: undefined,
        owner: 'owner',
        type: 'Org',
      },
      {
        id: '1',
        launchTime: moment(new Date()).subtract(3, 'minute').toDate(),
        owner: 'owner',
        type: 'Org',
      },
      {
        id: '0',
        launchTime: undefined,
        owner: 'owner',
        type: 'Org',
      },
    ];
    runnersTest.sort(oldestFirstStrategy);
    expect(runnersTest[0].launchTime).toBeUndefined();
    expect(runnersTest[1].launchTime).toBeDefined();
    expect(runnersTest[2].launchTime).not.toBeDefined();
  });
});

describe('Scale down runners', () => {
  beforeEach(() => {
    process.env = { ...cleanEnv };
    process.env.GITHUB_APP_KEY_BASE64 = 'TEST_CERTIFICATE_DATA';
    process.env.GITHUB_APP_ID = '1337';
    process.env.GITHUB_APP_CLIENT_ID = 'TEST_CLIENT_ID';
    process.env.GITHUB_APP_CLIENT_SECRET = 'TEST_CLIENT_SECRET';
    process.env.RUNNERS_MAXIMUM_COUNT = '3';
    process.env.SCALE_DOWN_CONFIG = '[]';
    process.env.ENVIRONMENT = ENVIRONMENT;
    process.env.MINIMUM_RUNNING_TIME_IN_MINUTES = MINIMUM_TIME_RUNNING_IN_MINUTES.toString();
    process.env.RUNNER_BOOT_TIME_IN_MINUTES = MINIMUM_BOOT_TIME.toString();
    process.env.COMPUTE_PROVIDER_TYPE = defaultComputeProvider;

    vi.clearAllMocks();
    // clearAllMocks keeps queued once-values; drop the ones a previous test
    // did not consume, so they cannot leak into the next test.
    for (const mock of [
      mockOctokit.actions.listSelfHostedRunnersForRepo,
      mockOctokit.actions.listSelfHostedRunnersForOrg,
      mockOctokit.actions.getSelfHostedRunnerForRepo,
      mockOctokit.actions.getSelfHostedRunnerForOrg,
    ]) {
      mock.mockReset();
    }
    mockOctokit.actions.listSelfHostedRunnersForRepo.mockResolvedValue({ data: { runners: [] }, headers: {} });
    mockOctokit.actions.listSelfHostedRunnersForOrg.mockResolvedValue({ data: { runners: [] }, headers: {} });
    githubCache.clients.clear();
    githubCache.runners.clear();
    githubCache.runnerStates.clear();

    mockedResolveCapability.mockReturnValue(() => mockComputeProvider);
    mockBootTimeExceeded.mockImplementation((runner) => {
      const launchTimePlusBootTime = moment(runner.launchTime).utc().add(MINIMUM_BOOT_TIME, 'minutes');
      return launchTimePlusBootTime < moment(new Date()).utc();
    });
    mockMarkOrphan.mockResolvedValue();
    mockUnmarkOrphan.mockResolvedValue();
    mockTerminateRunners.mockResolvedValue();

    mockOctokit.apps.getOrgInstallation.mockImplementation(() => ({
      data: {
        id: 'ORG',
      },
    }));
    mockOctokit.apps.getRepoInstallation.mockImplementation(() => ({
      data: {
        id: 'REPO',
      },
    }));

    // Drop queued once-values a previous test did not consume.
    mockOctokit.paginate.mockReset();
    mockOctokit.paginate.mockResolvedValue([]);
    mockOctokit.actions.deleteSelfHostedRunnerFromRepo.mockImplementation((repo) => {
      if (String(repo.runner_id).includes('busy')) {
        throw Error();
      }
      return { status: 204 };
    });

    mockOctokit.actions.deleteSelfHostedRunnerFromOrg.mockImplementation((repo) => {
      if (String(repo.runner_id).includes('busy')) {
        throw Error();
      }
      return { status: 204 };
    });

    mockOctokit.actions.getSelfHostedRunnerForRepo.mockImplementation((repo) => {
      if (String(repo.runner_id).includes('busy')) {
        return {
          data: { busy: true },
        };
      }
      return {
        data: { busy: false },
      };
    });
    mockOctokit.actions.getSelfHostedRunnerForOrg.mockImplementation((repo) => {
      if (String(repo.runner_id).includes('busy')) {
        return {
          data: { busy: true },
        };
      }
      return {
        data: { busy: false },
      };
    });

    mockedAppAuth.mockResolvedValue({
      type: 'app',
      token: 'token',
      appId: 1,
      expiresAt: 'some-date',
    });
    mockedInstallationAuth.mockResolvedValue({
      type: 'token',
      tokenType: 'installation',
      token: 'token',
      createdAt: 'some-date',
      expiresAt: 'some-date',
      permissions: {},
      repositorySelection: 'all',
      installationId: 0,
    });
    mockCreateClient.mockResolvedValue(mockOctokit as unknown as Octokit);
  });

  it.each(['Org', 'Repo'] as const)('preserves legacy %s providers without GitHub identity fields', async (type) => {
    const runner = createRunnerTestData('legacy-provider', type, 60, true, false, true);
    delete runner.githubRunnerName;
    delete runner.githubRunnerId;
    mockGitHubRunners([runner]);
    mockListRunners.mockResolvedValueOnce([]).mockResolvedValueOnce([runner]).mockResolvedValue([]);
    await scaleDown();
    expect(mockOctokit.paginate).toHaveBeenCalledWith(
      expect.anything(),
      expect.not.objectContaining({ name: expect.anything() }),
    );
    expect(mockTerminateRunners).toHaveBeenCalledWith(runner.id);
  });

  it.each([false, true])(
    'retains a busy legacy suffix match after an expected-name miss (orphan: %s)',
    async (orphan) => {
      const runner = createRunnerTestData('vm-123', 'Org', 60, true, true, false);
      runner.githubRunnerName = `configured-${runner.id}`;
      delete runner.githubRunnerId;
      runner.orphan = orphan;
      const registered = { id: 42, name: `custom-${runner.id}`, busy: true, status: 'online' };
      mockOctokit.paginate.mockResolvedValue([registered]);
      mockOctokit.actions.getSelfHostedRunnerForOrg.mockResolvedValue({ data: registered });
      mockListRunners
        .mockResolvedValueOnce(orphan ? [runner] : [])
        .mockResolvedValueOnce(orphan ? [] : [runner])
        .mockResolvedValue([]);
      await scaleDown();
      expect(mockMarkOrphan).not.toHaveBeenCalled();
      expect(mockTerminateRunners).not.toHaveBeenCalled();
      if (orphan) expect(mockUnmarkOrphan).toHaveBeenCalledWith(runner.id);
    },
  );

  it('terminates a name-matched orphan whose listed registration is offline and busy', async () => {
    const runner = createRunnerTestData('offline-orphan', 'Org', 60, true, true, false);
    runner.orphan = true;
    runner.githubRunnerName = runner.id;
    delete runner.githubRunnerId;
    mockOctokit.paginate.mockResolvedValue([{ id: 42, name: runner.id, busy: true, status: 'offline' }]);
    mockedResolveCapability.mockReturnValue(() => ({
      ...mockComputeProvider,
      listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
    }));
    await scaleDown();
    expect(mockTerminateRunners).toHaveBeenCalledWith(runner.id);
    expect(mockUnmarkOrphan).not.toHaveBeenCalled();
    expect(mockOctokit.actions.getSelfHostedRunnerForOrg).not.toHaveBeenCalled();
  });

  it('captures eviction strategy once when page processing crosses the schedule window', async () => {
    const strategy = vi
      .spyOn(scaleDownConfig, 'getEvictionStrategy')
      .mockReturnValueOnce('newest_first')
      .mockReturnValue('oldest_first');
    const listPage = vi
      .fn()
      .mockResolvedValueOnce({ runners: [], nextToken: 'next' })
      .mockResolvedValueOnce({ runners: [] });
    mockedResolveCapability.mockReturnValue(() => ({ ...mockComputeProvider, listPage }));
    await scaleDown();
    expect(strategy).toHaveBeenCalledTimes(1);
    strategy.mockRestore();
  });

  it.each(['id', 'name'] as const)('preserves a busy custom-name paged runner verified by %s', async (identity) => {
    const runner = createRunnerTestData('vm-123', 'Org', 60, true, true, false);
    runner.githubRunnerName = 'build-worker';
    runner.githubRunnerId = identity === 'id' ? '42' : undefined;
    const registered = { id: 42, name: 'build-worker', status: 'online', busy: true };
    mockOctokit.paginate.mockResolvedValue([registered]);
    mockOctokit.actions.getSelfHostedRunnerForOrg.mockResolvedValue({ data: registered });
    mockedResolveCapability.mockReturnValue(() => ({
      ...mockComputeProvider,
      listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
    }));
    await scaleDown();
    runner.orphan = true;
    await scaleDown();
    expect(mockMarkOrphan).not.toHaveBeenCalled();
    expect(mockTerminateRunners).not.toHaveBeenCalled();
    expect(mockUnmarkOrphan).toHaveBeenCalledWith(runner.id);
  });

  it.each([false, true])('persists a name-verified identity before deletion (persistence fails: %s)', async (fails) => {
    const runner = createRunnerTestData('vm-123', 'Org', 60, true, false, true);
    runner.githubRunnerName = 'build-worker';
    delete runner.githubRunnerId;
    let storedId: string | undefined;
    let registered = true;
    let orphan = false;
    const setGitHubRunnerId = vi.fn(async (_id: string, value: string) => {
      if (fails) throw new Error('tag failed');
      storedId = value;
    });
    mockMarkOrphan.mockImplementation(async () => {
      orphan = true;
    });
    // Like GitHub, the listing stops returning the runner once it is deregistered.
    mockOctokit.paginate.mockImplementation(async () =>
      registered ? [{ id: 42, name: 'build-worker', busy: false, status: 'online' }] : [],
    );
    mockOctokit.actions.getSelfHostedRunnerForOrg.mockImplementation(async () => {
      if (!registered)
        throw new RequestError('missing', 404, {
          request: { method: 'GET', url: 'https://api.github.com/test', headers: {} },
        });
      return { data: { id: 42, name: 'build-worker', busy: false, status: 'online' } };
    });
    mockOctokit.actions.deleteSelfHostedRunnerFromOrg.mockImplementation(async () => {
      expect(storedId).toBe('42');
      registered = false;
      return { status: 204 };
    });
    if (!fails)
      mockTerminateRunners.mockRejectedValueOnce(new Error('termination failed')).mockResolvedValue(undefined);
    mockedResolveCapability.mockReturnValue(() => ({
      ...mockComputeProvider,
      setGitHubRunnerId,
      listPage: vi.fn(async () => ({ runners: [{ ...runner, githubRunnerId: storedId, orphan }] })),
    }));
    await scaleDown();
    if (fails) {
      expect(mockOctokit.actions.deleteSelfHostedRunnerFromOrg).not.toHaveBeenCalled();
      expect(mockTerminateRunners).not.toHaveBeenCalled();
    } else {
      expect(storedId).toBe('42');
      await scaleDown();
      await scaleDown();
      expect(mockTerminateRunners).toHaveBeenCalledTimes(2);
      expect(mockOctokit.actions.deleteSelfHostedRunnerFromOrg).toHaveBeenCalledTimes(1);
    }
  });

  it.each(['identity', 'busy', 'persist', 'delete', 'orphan-absent', 'orphan-present'])(
    'stops new cleanup operations when %s consumes the deadline reserve',
    async (stage) => {
      let remaining = 11000;
      const runner = createRunnerTestData('deadline', 'Org', 60, true, false, true);
      runner.githubRunnerName = 'build-worker';
      runner.githubRunnerId = undefined;
      runner.orphan = stage.startsWith('orphan');
      if (stage === 'orphan-absent') runner.githubRunnerId = '42';
      const registered = { id: 42, name: 'build-worker', busy: false, status: 'online' };
      // The busy check before deregistering lists again once the listing is
      // older than TERMINATION_LISTING_MAX_AGE_MS; that second listing uses
      // the reserve.
      let now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      let listings = 0;
      mockOctokit.paginate.mockImplementation(async () => {
        listings++;
        if (stage === 'identity' || stage.startsWith('orphan')) remaining = 9000;
        if (stage === 'busy') {
          if (listings === 1) now += TERMINATION_LISTING_MAX_AGE_MS + 1000;
          else remaining = 9000;
        }
        return stage === 'orphan-absent' ? [] : [registered];
      });
      mockOctokit.actions.getSelfHostedRunnerForOrg.mockImplementation(async () => {
        if (stage === 'busy' || stage === 'orphan-absent') remaining = 9000;
        if (stage === 'orphan-absent')
          throw new RequestError('missing', 404, {
            request: { method: 'GET', url: 'https://api.github.com/test', headers: {} },
          });
        return { data: registered };
      });
      const persist = vi.fn(async () => {
        if (stage === 'persist') remaining = 9000;
      });
      mockOctokit.actions.deleteSelfHostedRunnerFromOrg.mockImplementation(async () => {
        if (stage === 'delete') remaining = 9000;
        return { status: 204 };
      });
      mockedResolveCapability.mockReturnValue(() => ({
        ...mockComputeProvider,
        setGitHubRunnerId: persist,
        listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
      }));
      try {
        await scaleDown(() => remaining);
      } finally {
        clock.mockRestore();
      }
      expect(mockTerminateRunners).not.toHaveBeenCalled();
      expect(mockUnmarkOrphan).not.toHaveBeenCalled();
      expect(mockMarkOrphan).not.toHaveBeenCalled();
      if (stage !== 'delete') expect(mockOctokit.actions.deleteSelfHostedRunnerFromOrg).not.toHaveBeenCalled();
      if (stage === 'identity' || stage === 'busy') expect(persist).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    'does not verify registrations after authentication consumes the reserve (orphan: %s)',
    async (orphan) => {
      let remaining = 11000;
      const runner = createRunnerTestData('auth-deadline', 'Org', 60, true, false, true);
      runner.githubRunnerId = '42';
      runner.orphan = orphan;
      mockedInstallationAuth.mockImplementationOnce(async () => {
        remaining = 9000;
        return { token: 'token' } as never;
      });
      mockedResolveCapability.mockReturnValue(() => ({
        ...mockComputeProvider,
        listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
      }));
      await scaleDown(() => remaining);
      expect(mockOctokit.actions.getSelfHostedRunnerForOrg).not.toHaveBeenCalled();
      expect(mockTerminateRunners).not.toHaveBeenCalled();
      expect(mockMarkOrphan).not.toHaveBeenCalled();
    },
  );

  it('guards every pagination request and never caches incomplete verification', async () => {
    let remaining = 11000;
    const runner = createRunnerTestData('paged-deadline', 'Org', 60, true, false, true);
    delete runner.githubRunnerId;
    delete runner.githubRunnerName;
    mockListRunners.mockResolvedValueOnce([]).mockResolvedValueOnce([runner]);
    const request = vi.fn(async () => {
      remaining = 9000;
      return {};
    });
    mockOctokit.paginate.mockImplementationOnce(async () => {
      const guard = mockOctokit.hook.wrap.mock.calls.at(-1)![1];
      await guard(request, {});
      await guard(request, {});
      return [];
    });
    await scaleDown(() => remaining);
    expect(request).toHaveBeenCalledTimes(1);
    expect(githubCache.runners.size).toBe(0);
    expect(mockMarkOrphan).not.toHaveBeenCalled();
    expect(mockTerminateRunners).not.toHaveBeenCalled();
    expect(mockListRunners).toHaveBeenCalledTimes(2);
  });

  it.each([0, 1, 2])('stops legacy inventory listings after phase %s exhausts the reserve', async (phase) => {
    let remaining = phase === 0 ? 9000 : 11000;
    const runner = createRunnerTestData('legacy-deadline', 'Org', 60, true, false, true);
    mockListRunners.mockImplementation(async () => {
      if (mockListRunners.mock.calls.length === phase) remaining = 9000;
      return phase === 2 && mockListRunners.mock.calls.length === 2 ? [runner] : [];
    });
    await scaleDown(() => remaining);
    expect(mockListRunners).toHaveBeenCalledTimes(phase);
    expect(mockTerminateRunners).not.toHaveBeenCalled();
  });

  it('retains paged EC2 records without a trusted identity across sweeps', async () => {
    const runner = createRunnerTestData('untrusted-prefix', 'Org', 60, false, false, false);
    delete runner.githubRunnerName;
    delete runner.githubRunnerId;
    mockedResolveCapability.mockReturnValue(() => ({
      ...mockComputeProvider,
      listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
    }));
    await scaleDown();
    runner.orphan = true;
    await scaleDown();
    expect(mockOctokit.paginate).not.toHaveBeenCalled();
    expect(mockMarkOrphan).not.toHaveBeenCalled();
    expect(mockTerminateRunners).not.toHaveBeenCalled();
  });

  it('defers identity lookup during boot and evaluates the runner after registration', async () => {
    const runner = createRunnerTestData('booting', 'Org', 0, false, false, false);
    delete runner.githubRunnerId;
    mockedResolveCapability.mockReturnValue(() => ({
      ...mockComputeProvider,
      listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
    }));

    await scaleDown();
    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(mockOctokit.paginate).not.toHaveBeenCalled();
    expect(scaleLogs.error).not.toHaveBeenCalled();
    expect(mockMarkOrphan).not.toHaveBeenCalled();
    expect(mockTerminateRunners).not.toHaveBeenCalled();

    runner.githubRunnerId = '123';
    await scaleDown();
    expect(mockCreateClient).toHaveBeenCalled();
    expect(scaleLogs.error).not.toHaveBeenCalled();
    expect(mockTerminateRunners).not.toHaveBeenCalled();
  });

  it('retains an unverified runner after its boot grace expires', async () => {
    const runner = createRunnerTestData('boot-expired', 'Org', 0, false, false, false);
    delete runner.githubRunnerId;
    mockedResolveCapability.mockReturnValue(() => ({
      ...mockComputeProvider,
      listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
    }));
    await scaleDown();
    expect(scaleLogs.error).not.toHaveBeenCalled();

    runner.launchTime = moment()
      .subtract(MINIMUM_BOOT_TIME + 1, 'minutes')
      .toDate();
    await scaleDown();
    expect(mockOctokit.paginate).toHaveBeenCalled();
    expect(scaleLogs.error).toHaveBeenCalledWith(
      expect.stringContaining('not found by expected name'),
      expect.objectContaining({ code: 'UNVERIFIABLE_RUNNER', runnerId: runner.id }),
    );
    expect(mockMarkOrphan).not.toHaveBeenCalled();
    expect(mockTerminateRunners).not.toHaveBeenCalled();
  });

  it('retains a custom-name registration after an exact-name miss, including an existing orphan', async () => {
    const runner = createRunnerTestData('custom-name', 'Org', 60, true, true, false);
    delete runner.githubRunnerId;
    mockOctokit.paginate.mockResolvedValue([]);
    mockedResolveCapability.mockReturnValue(() => ({
      ...mockComputeProvider,
      listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
    }));
    await scaleDown();
    runner.orphan = true;
    await scaleDown();
    expect(mockMarkOrphan).not.toHaveBeenCalled();
    expect(mockTerminateRunners).not.toHaveBeenCalled();
    expect(scaleLogs.error).toHaveBeenCalledWith(
      expect.stringContaining('not found by expected name'),
      expect.objectContaining({ code: 'UNVERIFIABLE_RUNNER', runnerId: runner.id }),
    );
  });

  it('rejects an unidentifiable paged runner before creating a GitHub client', async () => {
    const runner = createRunnerTestData('no-identity', 'Org', 60, false, false, false);
    delete runner.githubRunnerName;
    delete runner.githubRunnerId;
    mockedResolveCapability.mockReturnValue(() => ({
      ...mockComputeProvider,
      listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
    }));
    await scaleDown();
    expect(mockedAppAuth).not.toHaveBeenCalled();
    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(scaleLogs.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ code: 'UNVERIFIABLE_RUNNER' }),
    );
  });

  it('logs paged scan totals and orphan termination', async () => {
    const runner = createRunnerTestData('verified-orphan', 'Org', 60, false, false, true);
    runner.orphan = true;
    runner.githubRunnerId = '42';
    mockOctokit.actions.getSelfHostedRunnerForOrg.mockRejectedValue(
      new RequestError('not found', 404, {
        request: { method: 'GET', url: 'https://api.github.com/test', headers: {} },
      }),
    );
    mockedResolveCapability.mockReturnValue(() => ({
      ...mockComputeProvider,
      listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
    }));
    await scaleDown();
    expect(scaleLogs.info).toHaveBeenCalledWith(`Terminating orphan runner '${runner.id}'.`);
    expect(scaleLogs.info).toHaveBeenCalledWith(
      'Scale-down inventory scan finished.',
      expect.objectContaining({
        pages: 1,
        scannedRunners: 1,
        terminatedRunners: 1,
        completed: true,
        stoppedForDeadline: false,
      }),
    );
  });

  describe('incremental stateless EC2 inventory', () => {
    it('cleans a page before a later listing failure and starts fresh against the reduced inventory', async () => {
      const first = createRunnerTestData('first-page', 'Org', 60, true, false, true);
      const second = createRunnerTestData('second-page', 'Org', 60, true, false, true);
      first.githubRunnerName = first.id;
      second.githubRunnerName = second.id;
      mockGitHubRunners([first, second]);
      const listPage = vi
        .fn()
        .mockResolvedValueOnce({ runners: [first], nextToken: 'page-2' })
        .mockImplementationOnce(() => {
          expect(mockTerminateRunners).toHaveBeenCalledWith(first.id);
          throw new Error('EC2 listing unavailable');
        });
      mockedResolveCapability.mockReturnValue(() => ({ ...mockComputeProvider, listPage }));
      await expect(scaleDown()).rejects.toThrow('EC2 listing unavailable');
      expect(scaleLogs.info).toHaveBeenCalledWith(
        'Scale-down inventory scan finished.',
        expect.objectContaining({ completed: false, pages: 1, terminatedRunners: 1 }),
      );
      // Terminated instances disappear from the next invocation's inventory.
      listPage.mockResolvedValue({ runners: [second] });
      await scaleDown();
      expect(listPage).toHaveBeenLastCalledWith(ENVIRONMENT, undefined);
      expect(mockTerminateRunners).toHaveBeenCalledWith(second.id);
      expect(mockTerminateRunners).toHaveBeenCalledTimes(2);
      expect(mockListRunners).not.toHaveBeenCalled();
      expect(mockOctokit.paginate).toHaveBeenCalledWith(
        expect.anything(),
        expect.not.objectContaining({ name: expect.anything() }),
      );
    });

    it('shares the idle allowance across pages in one invocation', async () => {
      process.env.SCALE_DOWN_CONFIG = JSON.stringify([{ idleCount: 1, cron: '* * * * * *', timeZone: 'UTC' }]);
      const first = createRunnerTestData('reserved', 'Org', 60, true, false, false);
      const second = createRunnerTestData('excess', 'Org', 60, true, false, true);
      mockGitHubRunners([first, second]);
      const listPage = vi
        .fn()
        .mockResolvedValueOnce({ runners: [first], nextToken: 'second' })
        .mockResolvedValue({ runners: [second] });
      mockedResolveCapability.mockReturnValue(() => ({ ...mockComputeProvider, listPage }));
      await scaleDown();
      expect(mockTerminateRunners).toHaveBeenCalledWith(second.id);
      expect(mockTerminateRunners).not.toHaveBeenCalledWith(first.id);
      expect(listPage).toHaveBeenLastCalledWith(ENVIRONMENT, 'second');
    });

    it('stops before the deadline after retaining completed cleanup', async () => {
      let remaining = 60000;
      const first = createRunnerTestData('first', 'Org', 60, true, false, true);
      const second = createRunnerTestData('second', 'Org', 60, true, false, true);
      mockGitHubRunners([first, second]);
      mockTerminateRunners.mockImplementationOnce(async () => {
        remaining = 0;
      });
      const listPage = vi.fn().mockResolvedValue({ runners: [first, second], nextToken: 'next' });
      mockedResolveCapability.mockReturnValue(() => ({ ...mockComputeProvider, listPage }));
      await scaleDown(() => remaining);
      expect(scaleLogs.info).toHaveBeenCalledWith(
        expect.stringContaining('Stopping scale-down'),
        expect.objectContaining({ remainingTimeMs: 0 }),
      );
      expect(scaleLogs.info).toHaveBeenCalledWith(
        'Scale-down inventory scan finished.',
        expect.objectContaining({ completed: false, stoppedForDeadline: true }),
      );
      expect(mockTerminateRunners).toHaveBeenCalledTimes(1);
      expect(listPage).toHaveBeenCalledTimes(1);
    });

    it.each(['Org', 'Repo'] as const)(
      'looks up and rechecks a known %s registration ID from one listing',
      async (type) => {
        const runner = createRunnerTestData('known-id', type, 60, true, false, true);
        runner.githubRunnerId = '42';
        runner.githubRunnerName = undefined;
        const get =
          type === 'Org'
            ? mockOctokit.actions.getSelfHostedRunnerForOrg
            : mockOctokit.actions.getSelfHostedRunnerForRepo;
        const listed = { id: 42, name: runner.id, busy: false, status: 'online' };
        mockOctokit.paginate.mockResolvedValue([listed]);
        get.mockResolvedValue({ data: listed });
        mockedResolveCapability.mockReturnValue(() => ({
          ...mockComputeProvider,
          listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
        }));
        await scaleDown();
        expect(mockOctokit.paginate).toHaveBeenCalledTimes(1);
        expect(mockOctokit.paginate).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ per_page: 100 }),
        );
        expect(get).not.toHaveBeenCalled();
        expect(mockTerminateRunners).toHaveBeenCalledWith(runner.id);
      },
    );

    describe('batched GitHub lookups', () => {
      const registeredRunner = (name: string, minutesLaunchedAgo: number, githubRunnerId: number) => {
        const runner = createRunnerTestData(name, 'Org', minutesLaunchedAgo, true, false, false);
        runner.githubRunnerId = String(githubRunnerId);
        runner.githubRunnerName = undefined;
        return runner;
      };
      const listedRunner = (runner: RunnerInfo, busy: boolean) => ({
        id: Number(runner.githubRunnerId),
        name: runner.id,
        busy,
        status: 'online',
      });

      it('lists GitHub runners once per invocation and makes no per-runner requests', async () => {
        const busy = registeredRunner('busy', 60, 41);
        const idle = registeredRunner('idle', 60, 42);
        const idleOnNextPage = registeredRunner('idle-next-page', 60, 43);
        const young = registeredRunner('young', 1, 44);
        // The young runner is idle but under the minimum running time.
        const listed = [
          listedRunner(busy, true),
          listedRunner(idle, false),
          listedRunner(idleOnNextPage, false),
          listedRunner(young, false),
        ];
        mockOctokit.paginate.mockResolvedValue(listed);
        mockOctokit.actions.getSelfHostedRunnerForOrg.mockImplementation(async ({ runner_id }) => ({
          data: listed.find((registered) => registered.id === runner_id),
        }));
        const listPage = vi
          .fn()
          .mockResolvedValueOnce({ runners: [busy, idle, young], nextToken: 'page-2' })
          .mockResolvedValueOnce({ runners: [idleOnNextPage] });
        mockedResolveCapability.mockReturnValue(() => ({ ...mockComputeProvider, listPage }));

        await scaleDown();

        expect(mockOctokit.paginate).toHaveBeenCalledTimes(1);
        expect(mockOctokit.actions.getSelfHostedRunnerForOrg).not.toHaveBeenCalled();
        expect(mockTerminateRunners).toHaveBeenCalledWith(idle.id);
        expect(mockTerminateRunners).toHaveBeenCalledWith(idleOnNextPage.id);
        expect(mockTerminateRunners).not.toHaveBeenCalledWith(busy.id);
        expect(mockTerminateRunners).not.toHaveBeenCalledWith(young.id);
      });

      it('lists runners again once the listing is older than the maximum age', async () => {
        // A runner can pick up a job after the listing. Once the listing is
        // too old, the runner is read from a new listing, so its idle window
        // is not started from the stale idle reading.
        process.env.SCALE_DOWN_IDLE_CONFIRMATION_SECONDS = '300';
        const first = registeredRunner('first', 60, 41);
        const second = registeredRunner('second', 60, 42);
        let now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
        mockOctokit.paginate
          .mockResolvedValueOnce([listedRunner(first, false), listedRunner(second, false)])
          .mockResolvedValueOnce([listedRunner(first, false), listedRunner(second, true)]);
        const listPage = vi
          .fn()
          .mockResolvedValueOnce({ runners: [first], nextToken: 'page-2' })
          .mockImplementationOnce(async () => {
            now += RUNNER_LISTING_MAX_AGE_MS + 1000;
            return { runners: [second] };
          });
        mockedResolveCapability.mockReturnValue(() => ({ ...mockComputeProvider, listPage }));

        try {
          await scaleDown();
        } finally {
          clock.mockRestore();
        }

        expect(mockOctokit.paginate).toHaveBeenCalledTimes(2);
        expect(mockMarkIdle).toHaveBeenCalledWith(first.id, expect.any(String));
        expect(mockMarkIdle).not.toHaveBeenCalledWith(second.id, expect.any(String));
        expect(mockOctokit.actions.getSelfHostedRunnerForOrg).not.toHaveBeenCalled();
        expect(mockTerminateRunners).not.toHaveBeenCalled();
      });

      it('retries a failed listing once the failure is older than the maximum age', async () => {
        const first = registeredRunner('first', 60, 41);
        const second = registeredRunner('second', 60, 42);
        let now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
        mockOctokit.paginate
          .mockRejectedValueOnce(new Error('listing unavailable'))
          .mockResolvedValueOnce([listedRunner(first, false), listedRunner(second, false)]);
        mockOctokit.actions.getSelfHostedRunnerForOrg.mockImplementation(async ({ runner_id }) => ({
          data: { id: runner_id, name: `runner-${runner_id}`, busy: false, status: 'online' },
        }));
        const listPage = vi
          .fn()
          .mockResolvedValueOnce({ runners: [first], nextToken: 'page-2' })
          .mockImplementationOnce(async () => {
            now += RUNNER_LISTING_MAX_AGE_MS + 1000;
            return { runners: [second] };
          });
        mockedResolveCapability.mockReturnValue(() => ({ ...mockComputeProvider, listPage }));

        try {
          await scaleDown();
        } finally {
          clock.mockRestore();
        }

        expect(mockOctokit.paginate).toHaveBeenCalledTimes(2);
        // first: per-runner lookup and recheck. second: both from the new listing.
        expect(mockOctokit.actions.getSelfHostedRunnerForOrg).toHaveBeenCalledTimes(2);
        expect(mockTerminateRunners).toHaveBeenCalledWith(first.id);
        expect(mockTerminateRunners).toHaveBeenCalledWith(second.id);
      });

      it('judges every tagged orphan from one listing', async () => {
        const gone = registeredRunner('gone', 60, 41);
        const online = registeredRunner('online', 60, 42);
        const offlineBusy = registeredRunner('offline-busy', 60, 43);
        for (const runner of [gone, online, offlineBusy]) runner.orphan = true;
        mockOctokit.paginate.mockResolvedValue([
          listedRunner(online, false),
          { ...listedRunner(offlineBusy, true), status: 'offline' },
        ]);
        mockedResolveCapability.mockReturnValue(() => ({
          ...mockComputeProvider,
          listPage: vi.fn().mockResolvedValue({ runners: [gone, online, offlineBusy] }),
        }));

        await scaleDown();

        expect(mockOctokit.paginate).toHaveBeenCalledTimes(1);
        expect(mockOctokit.actions.getSelfHostedRunnerForOrg).not.toHaveBeenCalled();
        expect(mockTerminateRunners).toHaveBeenCalledWith(gone.id);
        expect(mockTerminateRunners).toHaveBeenCalledWith(offlineBusy.id);
        expect(mockTerminateRunners).not.toHaveBeenCalledWith(online.id);
        expect(mockUnmarkOrphan).toHaveBeenCalledWith(online.id);
      });

      it('lists again before removing a runner once the listing is older than the termination limit', async () => {
        // The removal reads a listing at most TERMINATION_LISTING_MAX_AGE_MS
        // old; a runner that became busy since the first listing is kept.
        const runner = registeredRunner('became-busy', 60, 42);
        let now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
        mockOctokit.paginate
          .mockImplementationOnce(async () => {
            now += TERMINATION_LISTING_MAX_AGE_MS + 1000;
            return [listedRunner(runner, false)];
          })
          .mockResolvedValueOnce([listedRunner(runner, true)]);
        mockedResolveCapability.mockReturnValue(() => ({
          ...mockComputeProvider,
          listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
        }));

        try {
          await scaleDown();
        } finally {
          clock.mockRestore();
        }

        expect(mockOctokit.paginate).toHaveBeenCalledTimes(2);
        expect(mockOctokit.actions.getSelfHostedRunnerForOrg).not.toHaveBeenCalled();
        expect(mockOctokit.actions.deleteSelfHostedRunnerFromOrg).not.toHaveBeenCalled();
        expect(mockTerminateRunners).not.toHaveBeenCalled();
      });

      it('finds runners without a GitHub ID by name in the listing', async () => {
        const named = createRunnerTestData('named', 'Org', 60, true, false, true);
        delete named.githubRunnerId;
        const other = createRunnerTestData('other', 'Org', 60, true, false, true);
        delete other.githubRunnerId;
        mockOctokit.paginate.mockResolvedValue([
          { id: 42, name: named.githubRunnerName, busy: false, status: 'online' },
          { id: 43, name: other.githubRunnerName, busy: false, status: 'online' },
        ]);
        mockedResolveCapability.mockReturnValue(() => ({
          ...mockComputeProvider,
          listPage: vi.fn().mockResolvedValue({ runners: [named, other] }),
        }));

        await scaleDown();

        expect(mockOctokit.paginate).toHaveBeenCalledTimes(1);
        expect(mockOctokit.paginate).toHaveBeenCalledWith(
          expect.anything(),
          expect.not.objectContaining({ name: expect.anything() }),
        );
        expect(mockTerminateRunners).toHaveBeenCalledWith(named.id);
        expect(mockTerminateRunners).toHaveBeenCalledWith(other.id);
      });

      it('falls back to per-runner lookups once when the listing fails', async () => {
        const first = registeredRunner('first', 60, 42);
        const second = registeredRunner('second', 60, 43);
        mockOctokit.paginate.mockRejectedValue(new Error('listing unavailable'));
        mockOctokit.actions.getSelfHostedRunnerForOrg.mockImplementation(async ({ runner_id }) => ({
          data: { id: runner_id, name: `runner-${runner_id}`, busy: false, status: 'online' },
        }));
        mockedResolveCapability.mockReturnValue(() => ({
          ...mockComputeProvider,
          listPage: vi.fn().mockResolvedValue({ runners: [first, second] }),
        }));

        await scaleDown();

        expect(mockOctokit.paginate).toHaveBeenCalledTimes(1);
        // One lookup and one recheck before removal, for each runner.
        expect(mockOctokit.actions.getSelfHostedRunnerForOrg).toHaveBeenCalledTimes(4);
        expect(mockTerminateRunners).toHaveBeenCalledWith(first.id);
        expect(mockTerminateRunners).toHaveBeenCalledWith(second.id);
      });

      it('marks a runner missing from the listing as orphan instead of terminating it', async () => {
        const missing = registeredRunner('missing', 60, 42);
        mockOctokit.paginate.mockResolvedValue([]);
        mockedResolveCapability.mockReturnValue(() => ({
          ...mockComputeProvider,
          listPage: vi.fn().mockResolvedValue({ runners: [missing] }),
        }));

        await scaleDown();

        expect(mockMarkOrphan).toHaveBeenCalledWith(missing.id);
        expect(mockTerminateRunners).not.toHaveBeenCalled();
        expect(mockOctokit.actions.getSelfHostedRunnerForOrg).not.toHaveBeenCalled();
      });
    });

    it('continues after one runner lookup fails on a page', async () => {
      const first = createRunnerTestData('failed-lookup', 'Org', 60, true, false, false);
      const second = createRunnerTestData('working-lookup', 'Org', 60, true, false, true);
      first.githubRunnerName = first.id;
      second.githubRunnerName = second.id;
      mockGitHubRunners([second]);
      mockOctokit.paginate.mockRejectedValueOnce(new Error('GitHub unavailable'));
      mockedResolveCapability.mockReturnValue(() => ({
        ...mockComputeProvider,
        listPage: vi.fn().mockResolvedValue({ runners: [first, second] }),
      }));
      await scaleDown();
      expect(mockTerminateRunners).toHaveBeenCalledWith(second.id);
      expect(mockTerminateRunners).not.toHaveBeenCalledWith(first.id);
    });
  });

  it('selects Apps before owner-cache lookup and reuses clients within each App', async () => {
    process.env.SCALE_DOWN_CONFIG = '[]';
    const runners = ['first', 'second', 'third'].map((id) => createRunnerTestData(id, 'Org', 60, true, false, false));
    mockGitHubRunners(runners);
    mockListRunners.mockResolvedValueOnce([]).mockResolvedValueOnce(runners).mockResolvedValue([]);
    const authentication = { type: 'app' as const, token: 'token', appId: 1 };
    mockedAppAuth
      .mockResolvedValueOnce({ ...authentication, appIndex: 0 })
      .mockResolvedValue({ ...authentication, appIndex: 1 });
    vi.mocked(ghAuth.getStoredInstallationId).mockResolvedValue(123);
    try {
      await scaleDown();
      expect(mockedInstallationAuth).toHaveBeenCalledTimes(2);
      expect(mockedInstallationAuth).toHaveBeenCalledWith(123, '', 0);
      expect(mockedInstallationAuth).toHaveBeenCalledWith(123, '', 1);
      expect(githubCache.clients.has(`0:Org:${runners[0].owner}`)).toBe(true);
      expect(githubCache.clients.has(`1:Org:${runners[0].owner}`)).toBe(true);
    } finally {
      vi.mocked(ghAuth.getStoredInstallationId).mockResolvedValue(undefined);
    }
  });

  const endpoints = ['https://api.github.com', 'https://github.enterprise.something', 'https://companyname.ghe.com'];

  describe.each(endpoints)('for %s', (endpoint) => {
    beforeEach(() => {
      if (endpoint.includes('enterprise') || endpoint.endsWith('.ghe.com')) {
        process.env.GHES_URL = endpoint;
      }
    });

    const runnerTypes: RunnerType[] = ['Org', 'Repo'];
    describe.each(runnerTypes)('For %s runners.', (type) => {
      it(`Should terminate runner without idle config ${type} runners.`, async () => {
        const runners = [
          createRunnerTestData('idle-1', type, MINIMUM_TIME_RUNNING_IN_MINUTES - 1, true, false, false),
          createRunnerTestData('idle-2', type, MINIMUM_TIME_RUNNING_IN_MINUTES + 4, true, false, true),
          createRunnerTestData('busy-1', type, MINIMUM_TIME_RUNNING_IN_MINUTES + 3, true, false, false),
          createRunnerTestData('booting-1', type, MINIMUM_BOOT_TIME - 1, false, false, false),
        ];

        mockGitHubRunners(runners);
        mockProviderRunners(runners);

        await scaleDown();

        expect(mockListRunners).toHaveBeenCalledWith(ENVIRONMENT);

        if (type === 'Repo') {
          expect(mockOctokit.apps.getRepoInstallation).toHaveBeenCalled();
        } else {
          expect(mockOctokit.apps.getOrgInstallation).toHaveBeenCalled();
        }

        checkTerminated(runners);
        checkNonTerminated(runners);
      });

      it(`Should respect idle runner with minimum running time not exceeded.`, async () => {
        const runners = [createRunnerTestData('idle-1', type, MINIMUM_TIME_RUNNING_IN_MINUTES - 1, true, false, false)];

        mockGitHubRunners(runners);
        mockProviderRunners(runners);

        await scaleDown();

        checkTerminated(runners);
        checkNonTerminated(runners);
      });

      it(`Should respect busy runner.`, async () => {
        const runners = [createRunnerTestData('busy-1', type, MINIMUM_TIME_RUNNING_IN_MINUTES + 1, true, false, false)];

        mockGitHubRunners(runners);
        mockProviderRunners(runners);

        await scaleDown();

        checkTerminated(runners);
        checkNonTerminated(runners);
      });

      it(`Should not terminate runner with bypass-removal tag set.`, async () => {
        const runners = [
          createRunnerTestData('idle-with-bypass', type, MINIMUM_TIME_RUNNING_IN_MINUTES + 10, true, false, false),
        ];
        runners[0].bypassRemoval = true;

        mockGitHubRunners(runners);
        mockProviderRunners(runners);

        await scaleDown();

        expect(mockTerminateRunners).not.toHaveBeenCalled();
        checkNonTerminated(runners);
      });

      it(`Should not terminate orphaned runner with bypass-removal tag set.`, async () => {
        const orphanRunner = createRunnerTestData('orphan-bypass', type, MINIMUM_BOOT_TIME + 1, false, false, false);
        orphanRunner.bypassRemoval = true;

        const idleRunner = createRunnerTestData('idle-1', type, MINIMUM_BOOT_TIME + 1, true, false, false);
        const runners = [orphanRunner, idleRunner];

        mockGitHubRunners([idleRunner]);
        mockProviderRunners(runners);

        await scaleDown();

        orphanRunner.orphan = true;

        await scaleDown();

        expect(mockTerminateRunners).not.toHaveBeenCalledWith(orphanRunner.id);
      });

      it(`Should not terminate a runner that became busy just before deregister runner.`, async () => {
        const runners = [
          createRunnerTestData(
            'job-just-start-at-deregister-1',
            type,
            MINIMUM_TIME_RUNNING_IN_MINUTES + 1,
            true,
            false,
            false,
          ),
        ];

        mockGitHubRunners(runners);
        mockProviderRunners(runners);
        mockOctokit.actions.deleteSelfHostedRunnerFromRepo.mockImplementation(() => {
          return { status: 500 };
        });

        mockOctokit.actions.deleteSelfHostedRunnerFromOrg.mockImplementation(() => {
          return { status: 500 };
        });

        await expect(scaleDown()).resolves.not.toThrow();

        checkTerminated(runners);
        checkNonTerminated(runners);
      });

      it(`Should terminate orphan (Non JIT)`, async () => {
        const orphanRunner = createRunnerTestData('orphan-1', type, MINIMUM_BOOT_TIME + 1, false, false, false);
        const idleRunner = createRunnerTestData('idle-1', type, MINIMUM_BOOT_TIME + 1, true, false, false);
        const runners = [orphanRunner, idleRunner];

        mockGitHubRunners([idleRunner]);
        mockProviderRunners(runners);

        await scaleDown();

        checkTerminated(runners);
        checkNonTerminated(runners);

        expect(mockMarkOrphan).toHaveBeenCalledWith(orphanRunner.id);
        expect(mockMarkOrphan).not.toHaveBeenCalledWith(idleRunner.id);

        orphanRunner.orphan = true;
        orphanRunner.shouldBeTerminated = true;

        await scaleDown();

        checkTerminated(runners);
        checkNonTerminated(runners);
      });

      it('preserves a runner registered after orphan marking when its registration ID tag is missing', async () => {
        const runner = createRunnerTestData('late-registration', type, MINIMUM_BOOT_TIME + 1, true, true, false);
        mockProviderRunners([runner]);
        mockGitHubRunners([runner]);

        await scaleDown();

        expect(mockTerminateRunners).not.toHaveBeenCalled();
        expect(mockUnmarkOrphan).toHaveBeenCalledWith(runner.id);
      });

      it('preserves an untagged orphan when GitHub listing fails', async () => {
        const runner = createRunnerTestData('unverified', type, MINIMUM_BOOT_TIME + 1, false, true, false);
        mockProviderRunners([runner]);
        mockOctokit.paginate.mockRejectedValue(new Error('GitHub unavailable'));

        await scaleDown();

        expect(mockTerminateRunners).not.toHaveBeenCalled();
        expect(mockUnmarkOrphan).not.toHaveBeenCalled();
      });

      it('continues processing orphans after a tagged runner lookup fails', async () => {
        const unverified = createRunnerTestData(
          'unverified',
          type,
          MINIMUM_BOOT_TIME + 1,
          false,
          true,
          false,
          undefined,
          123,
        );
        const orphan = createRunnerTestData('orphan-next', type, MINIMUM_BOOT_TIME + 1, false, true, true);
        mockProviderRunners([unverified, orphan]);
        mockGitHubRunners([]);
        // The listing fails, so the tagged orphan is read by ID.
        mockOctokit.paginate.mockRejectedValueOnce(new Error('listing unavailable'));
        mockOctokit.actions.getSelfHostedRunnerForOrg.mockRejectedValue(new Error('GitHub unavailable'));
        mockOctokit.actions.getSelfHostedRunnerForRepo.mockRejectedValue(new Error('GitHub unavailable'));

        await scaleDown();

        expect(mockTerminateRunners).not.toHaveBeenCalledWith(unverified.id);
        expect(mockTerminateRunners).toHaveBeenCalledWith(orphan.id);
      });

      it('continues processing orphans after a provider termination fails', async () => {
        const first = createRunnerTestData('first', type, MINIMUM_BOOT_TIME + 1, false, true, false, undefined, 123);
        const next = createRunnerTestData('next', type, MINIMUM_BOOT_TIME + 1, false, true, true);
        mockProviderRunners([first, next]);
        mockGitHubRunners([]);
        const missing = new RequestError('Not found', 404, {
          request: { method: 'GET', url: 'https://api.github.com/test', headers: {} },
        });
        mockOctokit.actions.getSelfHostedRunnerForOrg.mockRejectedValue(missing);
        mockOctokit.actions.getSelfHostedRunnerForRepo.mockRejectedValue(missing);
        mockTerminateRunners.mockRejectedValueOnce(new Error('EC2 unavailable')).mockResolvedValue(undefined);

        await scaleDown();

        expect(mockTerminateRunners).toHaveBeenCalledWith(next.id);
      });

      it('preserves orphans whose ownership cannot be verified', async () => {
        const runner = createRunnerTestData('unknown-owner', type, MINIMUM_BOOT_TIME + 1, false, true, false);
        runner.owner = '';
        mockProviderRunners([runner]);

        await scaleDown();

        expect(mockTerminateRunners).not.toHaveBeenCalled();
      });

      it('Should test if orphaned runner, untag if online and busy, else terminate (JIT)', async () => {
        const orphanRunner = createRunnerTestData(
          'orphan-jit',
          type,
          MINIMUM_BOOT_TIME + 1,
          false,
          true,
          false,
          undefined,
          1234567890,
        );
        const runners = [orphanRunner];

        mockProviderRunners(runners);

        mockOctokit.paginate.mockResolvedValue([
          { id: 1234567890, name: orphanRunner.id, busy: true, status: 'online' },
        ]);

        await scaleDown();

        expect(mockUnmarkOrphan).toHaveBeenCalledWith(orphanRunner.id);
        expect(mockTerminateRunners).not.toHaveBeenCalledWith(orphanRunner.id);

        mockOctokit.paginate.mockResolvedValue([
          { id: 1234567890, name: orphanRunner.id, busy: true, status: 'offline' },
        ]);

        await scaleDown();

        expect(mockTerminateRunners).toHaveBeenCalledWith(orphanRunner.id);
      });

      it.each([false, true])('retains a runner after 404 when owner access fails (orphan=%s)', async (orphan) => {
        const runner = createRunnerTestData(
          'lost-access',
          type,
          MINIMUM_TIME_RUNNING_IN_MINUTES + 1,
          false,
          orphan,
          true,
          undefined,
          1234567890,
        );
        mockGitHubRunners([runner]);
        mockProviderRunners([runner]);
        const missing = new RequestError('Not found', 404, {
          request: { method: 'GET', url: 'https://api.github.com/test', headers: {} },
        });
        const get =
          type === 'Repo'
            ? mockOctokit.actions.getSelfHostedRunnerForRepo
            : mockOctokit.actions.getSelfHostedRunnerForOrg;
        const list =
          type === 'Repo'
            ? mockOctokit.actions.listSelfHostedRunnersForRepo
            : mockOctokit.actions.listSelfHostedRunnersForOrg;
        get.mockRejectedValue(missing);
        list.mockRejectedValue(missing);
        // An App that lost access to the owner cannot list its runners either.
        mockOctokit.paginate.mockRejectedValue(missing);
        await scaleDown();
        expect(list).toHaveBeenCalledWith(expect.objectContaining({ per_page: 100 }));
        expect(mockTerminateRunners).not.toHaveBeenCalled();
        expect(mockMarkOrphan).not.toHaveBeenCalled();
      });

      it('retains an orphan found on a later collection page after an App returns 404', async () => {
        const runner = createRunnerTestData(
          'failover-access',
          type,
          MINIMUM_BOOT_TIME + 1,
          false,
          true,
          true,
          undefined,
          1234567890,
        );
        mockGitHubRunners([]);
        mockProviderRunners([runner]);
        // The listing fails, so the orphan is read by ID.
        mockOctokit.paginate.mockRejectedValueOnce(new Error('listing unavailable'));
        const get =
          type === 'Repo'
            ? mockOctokit.actions.getSelfHostedRunnerForRepo
            : mockOctokit.actions.getSelfHostedRunnerForOrg;
        const list =
          type === 'Repo'
            ? mockOctokit.actions.listSelfHostedRunnersForRepo
            : mockOctokit.actions.listSelfHostedRunnersForOrg;
        get.mockRejectedValueOnce(
          new RequestError('Not found', 404, {
            request: { method: 'GET', url: 'https://api.github.com/test', headers: {} },
          }),
        );
        list.mockResolvedValueOnce({
          data: { runners: Array.from({ length: 100 }, (_, id) => ({ id })) },
          headers: {},
        });
        list.mockResolvedValueOnce({
          data: { runners: [{ id: 1234567890, busy: true, name: runner.id }] },
          headers: {},
        });
        await scaleDown();
        expect(list).toHaveBeenCalledWith(expect.objectContaining({ per_page: 100, page: 2 }));
        expect(mockTerminateRunners).not.toHaveBeenCalled();
        expect(mockOctokit.actions.deleteSelfHostedRunnerFromOrg).not.toHaveBeenCalled();
        expect(mockOctokit.actions.deleteSelfHostedRunnerFromRepo).not.toHaveBeenCalled();
      });

      it('retains an orphan when the deadline expires before collection access verification', async () => {
        const runner = createRunnerTestData(
          'deadline-access',
          type,
          MINIMUM_TIME_RUNNING_IN_MINUTES + 1,
          false,
          true,
          true,
          undefined,
          1234567890,
        );
        mockGitHubRunners([]);
        mockProviderRunners([runner]);
        // The listing fails, so the orphan is read by ID.
        mockOctokit.paginate.mockRejectedValueOnce(new Error('listing unavailable'));
        let remaining = 60000;
        const get =
          type === 'Repo'
            ? mockOctokit.actions.getSelfHostedRunnerForRepo
            : mockOctokit.actions.getSelfHostedRunnerForOrg;
        get.mockImplementationOnce(async () => {
          remaining = 9000;
          throw new RequestError('Not found', 404, {
            request: { method: 'GET', url: 'https://api.github.com/test', headers: {} },
          });
        });
        await scaleDown(() => remaining);
        expect(mockOctokit.actions.listSelfHostedRunnersForRepo).not.toHaveBeenCalled();
        expect(mockOctokit.actions.listSelfHostedRunnersForOrg).not.toHaveBeenCalled();
        expect(mockTerminateRunners).not.toHaveBeenCalled();
      });

      it('Should handle 404 error when checking orphaned runner (JIT) - treat as orphaned', async () => {
        const orphanRunner = createRunnerTestData(
          'orphan-jit-404',
          type,
          MINIMUM_BOOT_TIME + 1,
          false,
          true,
          true,
          undefined,
          1234567890,
        );
        const runners = [orphanRunner];

        mockGitHubRunners([]);
        mockProviderRunners(runners);

        // The listing fails, so the runner is read by ID.
        mockOctokit.paginate.mockRejectedValueOnce(new Error('listing unavailable'));
        const error404 = new RequestError('Runner not found', 404, {
          request: {
            method: 'GET',
            url: 'https://api.github.com/test',
            headers: {},
          },
        });

        if (type === 'Repo') {
          mockOctokit.actions.getSelfHostedRunnerForRepo.mockRejectedValueOnce(error404);
        } else {
          mockOctokit.actions.getSelfHostedRunnerForOrg.mockRejectedValueOnce(error404);
        }

        await scaleDown();

        expect(mockTerminateRunners).toHaveBeenCalledWith(orphanRunner.id);
      });

      it('Should handle 404 error when checking runner busy state - treat as not busy', async () => {
        const runner = createRunnerTestData('runner-404', type, MINIMUM_TIME_RUNNING_IN_MINUTES + 1, true, false, true);
        const runners = [runner];

        mockGitHubRunners(runners);
        mockProviderRunners(runners);

        // The listing fails, so the runner is read by ID.
        mockOctokit.paginate.mockRejectedValueOnce(new Error('listing unavailable'));
        const error404 = new RequestError('Runner not found', 404, {
          request: {
            method: 'GET',
            url: 'https://api.github.com/test',
            headers: {},
          },
        });

        if (type === 'Repo') {
          mockOctokit.actions.getSelfHostedRunnerForRepo.mockRejectedValueOnce(error404);
        } else {
          mockOctokit.actions.getSelfHostedRunnerForOrg.mockRejectedValueOnce(error404);
        }

        await scaleDown();

        checkTerminated(runners);
      });

      it('Should re-throw non-404 errors when checking runner state', async () => {
        const orphanRunner = createRunnerTestData(
          'orphan-error',
          type,
          MINIMUM_BOOT_TIME + 1,
          false,
          true,
          false,
          undefined,
          1234567890,
        );
        const runners = [orphanRunner];

        mockGitHubRunners([]);
        mockProviderRunners(runners);

        // The listing fails, so the orphan is read by ID.
        mockOctokit.paginate.mockRejectedValueOnce(new Error('listing unavailable'));
        const error500 = new RequestError('Internal server error', 500, {
          request: {
            method: 'GET',
            url: 'https://api.github.com/test',
            headers: {},
          },
        });

        if (type === 'Repo') {
          mockOctokit.actions.getSelfHostedRunnerForRepo.mockRejectedValueOnce(error500);
        } else {
          mockOctokit.actions.getSelfHostedRunnerForOrg.mockRejectedValueOnce(error500);
        }

        await expect(scaleDown()).resolves.not.toThrow();

        expect(mockTerminateRunners).not.toHaveBeenCalledWith(orphanRunner.id);
      });

      it(`Should ignore errors when termination orphan fails.`, async () => {
        const orphanRunner = createRunnerTestData('orphan-1', type, MINIMUM_BOOT_TIME + 1, false, true, true);
        const runners = [orphanRunner];

        mockGitHubRunners([]);
        mockProviderRunners(runners);
        mockTerminateRunners.mockImplementation(() => {
          throw new Error('Failed to terminate');
        });

        await scaleDown();

        checkTerminated(runners);
        checkNonTerminated(runners);
      });

      describe('When orphan termination fails', () => {
        it(`Should not throw in case of list runner exception.`, async () => {
          const runners = [createRunnerTestData('orphan-1', type, MINIMUM_BOOT_TIME + 1, false, true, true)];

          mockGitHubRunners([]);
          mockProviderRunners(runners);
          mockListRunners.mockRejectedValueOnce(new Error('Failed to list runners'));

          await scaleDown();

          checkNonTerminated(runners);
        });

        it(`Should not throw in case of terminate runner exception.`, async () => {
          const runners = [createRunnerTestData('orphan-1', type, MINIMUM_BOOT_TIME + 1, false, true, true)];

          mockGitHubRunners([]);
          mockProviderRunners(runners);
          mockTerminateRunners.mockRejectedValue(new Error('Failed to terminate'));

          await scaleDown();

          checkNonTerminated(runners);
        });
      });

      it(`Should not terminate instance in case de-register fails.`, async () => {
        const runners = [createRunnerTestData('idle-1', type, MINIMUM_TIME_RUNNING_IN_MINUTES + 1, true, false, false)];

        mockOctokit.actions.deleteSelfHostedRunnerFromOrg.mockImplementation(() => {
          return { status: 500 };
        });
        mockOctokit.actions.deleteSelfHostedRunnerFromRepo.mockImplementation(() => {
          return { status: 500 };
        });

        mockGitHubRunners(runners);
        mockProviderRunners(runners);

        await expect(scaleDown()).resolves.not.toThrow();

        checkTerminated(runners);
        checkNonTerminated(runners);
      });

      it(`Should not throw an exception in case of failure during removing a runner.`, async () => {
        const runners = [createRunnerTestData('idle-1', type, MINIMUM_TIME_RUNNING_IN_MINUTES + 1, true, true, false)];

        mockOctokit.actions.deleteSelfHostedRunnerFromOrg.mockImplementation(() => {
          throw new Error('Failed to delete runner');
        });
        mockOctokit.actions.deleteSelfHostedRunnerFromRepo.mockImplementation(() => {
          throw new Error('Failed to delete runner');
        });

        mockGitHubRunners(runners);
        mockProviderRunners(runners);

        await expect(scaleDown()).resolves.not.toThrow();
      });

      it(`Should not terminate instance when de-registration throws an error.`, async () => {
        const runners = [createRunnerTestData('idle-1', type, MINIMUM_TIME_RUNNING_IN_MINUTES + 1, true, false, false)];

        const error502 = new RequestError('Server Error', 502, {
          request: {
            method: 'DELETE',
            url: 'https://api.github.com/test',
            headers: {},
          },
        });

        mockOctokit.actions.deleteSelfHostedRunnerFromOrg.mockImplementation(() => {
          throw error502;
        });
        mockOctokit.actions.deleteSelfHostedRunnerFromRepo.mockImplementation(() => {
          throw error502;
        });

        mockGitHubRunners(runners);
        mockProviderRunners(runners);

        await expect(scaleDown()).resolves.not.toThrow();

        expect(mockTerminateRunners).not.toHaveBeenCalled();
      });

      const evictionStrategies = ['oldest_first', 'newest_first'];
      describe.each(evictionStrategies)('When idle config defined', (evictionStrategy) => {
        const defaultConfig = {
          idleCount: 1,
          cron: '* * * * * *',
          timeZone: 'Europe/Amsterdam',
          evictionStrategy,
        };

        beforeEach(() => {
          process.env.SCALE_DOWN_CONFIG = JSON.stringify([defaultConfig]);
        });

        it(`Should terminate based on the the idle config with ${evictionStrategy} eviction strategy`, async () => {
          const runnerToTerminateTime =
            evictionStrategy === 'oldest_first'
              ? MINIMUM_TIME_RUNNING_IN_MINUTES + 5
              : MINIMUM_TIME_RUNNING_IN_MINUTES + 1;
          const runners = [
            createRunnerTestData('idle-1', type, MINIMUM_TIME_RUNNING_IN_MINUTES + 4, true, false, false),
            createRunnerTestData('idle-to-terminate', type, runnerToTerminateTime, true, false, true),
          ];

          mockGitHubRunners(runners);
          mockProviderRunners(runners);

          await scaleDown();

          const runnersToTerminate = runners.filter((runner) => runner.shouldBeTerminated);
          for (const toTerminate of runnersToTerminate) {
            expect(mockTerminateRunners).toHaveBeenCalledWith(toTerminate.id);
          }

          const runnersNotToTerminate = runners.filter((runner) => !runner.shouldBeTerminated);
          for (const notTerminated of runnersNotToTerminate) {
            expect(mockTerminateRunners).not.toHaveBeenCalledWith(notTerminated.id);
          }
        });
      });
    });
  });

  describe('Scale down with the idle confirmation window', () => {
    const CONFIRMATION_SECONDS = 300;

    beforeEach(() => {
      process.env.SCALE_DOWN_IDLE_CONFIRMATION_SECONDS = CONFIRMATION_SECONDS.toString();
    });

    it('starts the window instead of terminating on the first not-busy reading', async () => {
      const runners = [createRunnerTestData('idle-1', 'Org', MINIMUM_TIME_RUNNING_IN_MINUTES + 1, true, false, false)];
      mockGitHubRunners(runners);
      mockProviderRunners(runners);

      await scaleDown();

      expect(mockMarkIdle).toHaveBeenCalledWith(runners[0].id, expect.any(String));
      expect(mockTerminateRunners).not.toHaveBeenCalled();
    });

    it('defers termination while the window has not elapsed', async () => {
      const runners = [createRunnerTestData('idle-1', 'Org', MINIMUM_TIME_RUNNING_IN_MINUTES + 1, true, false, false)];
      runners[0].idleDetectedAt = new Date(Date.now() - (CONFIRMATION_SECONDS - 240) * 1000).toISOString();
      mockGitHubRunners(runners);
      mockProviderRunners(runners);

      await scaleDown();

      expect(mockMarkIdle).not.toHaveBeenCalled();
      expect(mockTerminateRunners).not.toHaveBeenCalled();
    });

    it('terminates once not-busy readings span the window', async () => {
      const runners = [createRunnerTestData('idle-1', 'Org', MINIMUM_TIME_RUNNING_IN_MINUTES + 1, true, false, true)];
      runners[0].idleDetectedAt = new Date(Date.now() - (CONFIRMATION_SECONDS + 60) * 1000).toISOString();
      mockGitHubRunners(runners);
      mockProviderRunners(runners);

      await scaleDown();

      expect(mockTerminateRunners).toHaveBeenCalledWith(runners[0].id);
    });

    it('uses the batched listing for the whole window and the removal', async () => {
      const runner = createRunnerTestData(
        'idle-batched',
        'Org',
        MINIMUM_TIME_RUNNING_IN_MINUTES + 1,
        true,
        false,
        true,
      );
      runner.githubRunnerId = '42';
      runner.githubRunnerName = undefined;
      const listed = { id: 42, name: runner.id, busy: false, status: 'online' };
      mockOctokit.paginate.mockResolvedValue([listed]);
      mockOctokit.actions.getSelfHostedRunnerForOrg.mockResolvedValue({ data: listed });
      mockedResolveCapability.mockReturnValue(() => ({
        ...mockComputeProvider,
        listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
      }));

      // First idle reading starts the window from the listing alone.
      await scaleDown();
      expect(mockMarkIdle).toHaveBeenCalledWith(runner.id, expect.any(String));
      expect(mockOctokit.actions.getSelfHostedRunnerForOrg).not.toHaveBeenCalled();

      // Still inside the window: no recheck.
      runner.idleDetectedAt = new Date(Date.now() - (CONFIRMATION_SECONDS - 60) * 1000).toISOString();
      await scaleDown();
      expect(mockOctokit.actions.getSelfHostedRunnerForOrg).not.toHaveBeenCalled();
      expect(mockTerminateRunners).not.toHaveBeenCalled();

      // Window elapsed: removal, with the busy check read from a fresh listing.
      runner.idleDetectedAt = new Date(Date.now() - (CONFIRMATION_SECONDS + 60) * 1000).toISOString();
      await scaleDown();
      expect(mockOctokit.actions.getSelfHostedRunnerForOrg).not.toHaveBeenCalled();
      expect(mockTerminateRunners).toHaveBeenCalledWith(runner.id);
    });

    it('resets the window when the batched listing shows the runner busy', async () => {
      const runner = createRunnerTestData(
        'busy-batched',
        'Org',
        MINIMUM_TIME_RUNNING_IN_MINUTES + 1,
        true,
        false,
        false,
      );
      runner.githubRunnerId = '42';
      runner.githubRunnerName = undefined;
      runner.idleDetectedAt = new Date(Date.now() - (CONFIRMATION_SECONDS + 60) * 1000).toISOString();
      mockOctokit.paginate.mockResolvedValue([{ id: 42, name: runner.id, busy: true, status: 'online' }]);
      mockedResolveCapability.mockReturnValue(() => ({
        ...mockComputeProvider,
        listPage: vi.fn().mockResolvedValue({ runners: [runner] }),
      }));

      await scaleDown();

      expect(mockUnmarkIdle).toHaveBeenCalledWith(runner.id);
      expect(mockOctokit.actions.getSelfHostedRunnerForOrg).not.toHaveBeenCalled();
      expect(mockTerminateRunners).not.toHaveBeenCalled();
    });

    it('clears the window when a runner reads busy again', async () => {
      // A busy reading is the signal that the earlier not-busy reading was stale; the window
      // must restart from scratch rather than keep counting from the first observation.
      const runners = [createRunnerTestData('idle-1', 'Org', MINIMUM_TIME_RUNNING_IN_MINUTES + 1, true, false, false)];
      runners[0].idleDetectedAt = new Date(Date.now() - (CONFIRMATION_SECONDS + 60) * 1000).toISOString();
      mockProviderRunners(runners);
      mockOctokit.paginate.mockResolvedValue([
        { id: runners[0].id, name: runners[0].id, busy: true, status: 'online' },
      ]);

      await scaleDown();

      expect(mockUnmarkIdle).toHaveBeenCalledWith(runners[0].id);
      expect(mockMarkIdle).not.toHaveBeenCalled();
      expect(mockTerminateRunners).not.toHaveBeenCalled();
    });

    it('clears the window for runners kept idle by the idle config', async () => {
      // A kept-idle runner is never evaluated for removal, so a marker left on it would go stale
      // and allow immediate termination once the idle count drops. The marker must be cleared.
      process.env.SCALE_DOWN_CONFIG = JSON.stringify([
        { idleCount: 1, cron: '* * * * * *', timeZone: 'Europe/Amsterdam' },
      ]);
      const runners = [createRunnerTestData('idle-1', 'Org', MINIMUM_TIME_RUNNING_IN_MINUTES + 1, true, false, false)];
      runners[0].idleDetectedAt = new Date(Date.now() - (CONFIRMATION_SECONDS + 60) * 1000).toISOString();
      mockGitHubRunners(runners);
      mockProviderRunners(runners);

      await scaleDown();

      expect(mockUnmarkIdle).toHaveBeenCalledWith(runners[0].id);
      expect(mockTerminateRunners).not.toHaveBeenCalled();
    });

    it('terminates on a single reading when the window is disabled (0)', async () => {
      process.env.SCALE_DOWN_IDLE_CONFIRMATION_SECONDS = '0';
      const runners = [createRunnerTestData('idle-1', 'Org', MINIMUM_TIME_RUNNING_IN_MINUTES + 1, true, false, true)];
      mockGitHubRunners(runners);
      mockProviderRunners(runners);

      await scaleDown();

      expect(mockMarkIdle).not.toHaveBeenCalled();
      expect(mockTerminateRunners).toHaveBeenCalledWith(runners[0].id);
    });
  });
});

function mockProviderRunners(runners: RunnerTestItem[]) {
  mockListRunners.mockImplementation(async (_environment, orphan) => {
    return runners.filter((runner) => !orphan || orphan === runner.orphan);
  });
}

function checkNonTerminated(runners: RunnerTestItem[]) {
  const notTerminated = runners.filter((runner) => !runner.shouldBeTerminated);
  for (const runner of notTerminated) {
    expect(mockTerminateRunners).not.toHaveBeenCalledWith(runner.id);
  }
}

function checkTerminated(runners: RunnerTestItem[]) {
  const runnersToTerminate = runners.filter((runner) => runner.shouldBeTerminated);
  expect(mockTerminateRunners).toHaveBeenCalledTimes(runnersToTerminate.length);
  for (const runner of runnersToTerminate) {
    expect(mockTerminateRunners).toHaveBeenCalledWith(runner.id);
  }
}

function mockGitHubRunners(runners: RunnerTestItem[]) {
  mockOctokit.paginate.mockResolvedValue(
    runners
      .filter((runner) => runner.registered)
      .map((runner) => {
        return {
          id: runner.id,
          name: runner.id,
          busy: runner.id.includes('busy'),
          status: 'online',
        };
      }),
  );
}

function createRunnerTestData(
  name: string,
  type: RunnerType,
  minutesLaunchedAgo: number,
  registered: boolean,
  orphan: boolean,
  shouldBeTerminated: boolean,
  owner?: string,
  runnerId?: number,
): RunnerTestItem {
  return {
    id: `i-${name}-${type.toLowerCase()}`,
    githubRunnerName: `i-${name}-${type.toLowerCase()}`,
    launchTime: moment(new Date()).subtract(minutesLaunchedAgo, 'minutes').toDate(),
    type,
    owner:
      owner ??
      (type === 'Repo' ? `${TEST_DATA.repositoryOwner}/${TEST_DATA.repositoryName}` : `${TEST_DATA.repositoryOwner}`),
    registered,
    orphan,
    shouldBeTerminated,
    githubRunnerId: runnerId !== undefined ? String(runnerId) : undefined,
    bypassRemoval: false,
  };
}

vi.mock('../github/app-failover', () => ({
  withAppFailover: async (index: number, create: (index: number) => Promise<unknown>) => create(index),
}));
