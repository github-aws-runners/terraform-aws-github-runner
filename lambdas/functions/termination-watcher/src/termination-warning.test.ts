import { EC2Client, Instance } from '@aws-sdk/client-ec2';
import { SSMClient, SendCommandCommand } from '@aws-sdk/client-ssm';
import { mockClient } from 'aws-sdk-client-mock';
import 'aws-sdk-client-mock-jest';
import { handle } from './termination-warning';
import { SpotInterruptionWarning, SpotTerminationDetail, InstanceStateChangeEvent } from './types';
import { metricEvent } from './metric-event';
import { deregisterRunner } from './deregister';

import { getInstances } from './ec2';
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('./metric-event', () => ({
  metricEvent: vi.fn(),
}));

vi.mock('./deregister', () => ({
  deregisterRunner: vi.fn(),
}));

vi.mock('./ec2', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getInstances: vi.fn(),
  };
});

mockClient(EC2Client);
const ssmMock = mockClient(SSMClient);

const config = {
  createSpotWarningMetric: true,
  createSpotTerminationMetric: false,
  tagFilters: { 'ghr:environment': 'test' },
  prefix: 'runners',
  enableRunnerDeregistration: true,
  stopRunnerOnSpotInterruption: false,
  ghesApiUrl: '',
};

const spotEvent: SpotInterruptionWarning<SpotTerminationDetail> = {
  version: '0',
  id: '1',
  'detail-type': 'EC2 Spot Instance Interruption Warning',
  source: 'aws.ec2',
  account: '123456789012',
  time: '2015-11-11T21:29:54Z',
  region: 'us-east-1',
  resources: ['arn:aws:ec2:us-east-1b:instance/i-abcd1111'],
  detail: {
    'instance-id': 'i-abcd1111',
    'instance-action': 'terminate',
  },
};

const stateChangeEvent: InstanceStateChangeEvent = {
  version: '0',
  id: '2',
  'detail-type': 'EC2 Instance State-change Notification',
  source: 'aws.ec2',
  account: '123456789012',
  time: '2015-11-11T21:30:00Z',
  region: 'us-east-1',
  resources: ['arn:aws:ec2:us-east-1b:instance/i-abcd1111'],
  detail: {
    'instance-id': 'i-abcd1111',
    state: 'shutting-down',
  },
};

const instance: Instance = {
  InstanceId: 'i-abcd1111',
  InstanceType: 't2.micro',
  Tags: [
    { Key: 'Name', Value: 'test-instance' },
    { Key: 'ghr:environment', Value: 'test' },
    { Key: 'ghr:created_by', Value: 'niek' },
  ],
  State: { Name: 'running' },
  LaunchTime: new Date('2021-01-01'),
};

describe('handle termination warning', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should emit metric for spot interruption events', async () => {
    vi.mocked(getInstances).mockResolvedValue([instance]);
    await handle(spotEvent, config);

    expect(metricEvent).toHaveBeenCalledWith(instance, spotEvent, 'SpotInterruptionWarning', expect.anything());
    expect(deregisterRunner).toHaveBeenCalledWith(instance, config);
  });

  it('should not emit metric when createSpotWarningMetric is false', async () => {
    vi.mocked(getInstances).mockResolvedValue([instance]);

    const noMetricConfig = { ...config, createSpotWarningMetric: false };
    await handle(spotEvent, noMetricConfig);
    expect(metricEvent).toHaveBeenCalledWith(instance, spotEvent, undefined, expect.anything());
    expect(deregisterRunner).toHaveBeenCalledWith(instance, noMetricConfig);
  });

  it('should not emit metric or deregister if filter not matched', async () => {
    vi.mocked(getInstances).mockResolvedValue([instance]);

    await handle(spotEvent, {
      createSpotWarningMetric: true,
      createSpotTerminationMetric: false,
      tagFilters: { 'ghr:environment': '_NO_MATCH_' },
      prefix: 'runners',
      enableRunnerDeregistration: true,
      stopRunnerOnSpotInterruption: false,
      ghesApiUrl: '',
    });

    expect(metricEvent).not.toHaveBeenCalled();
    expect(deregisterRunner).not.toHaveBeenCalled();
  });

  it('should not emit metric for instance state-change events but still deregister', async () => {
    vi.mocked(getInstances).mockResolvedValue([instance]);

    await handle(stateChangeEvent, config);

    expect(metricEvent).toHaveBeenCalledWith(instance, stateChangeEvent, undefined, expect.anything());
    expect(deregisterRunner).toHaveBeenCalledWith(instance, config);
  });

  describe('stop runner on spot interruption', () => {
    const stopConfig = { ...config, stopRunnerOnSpotInterruption: true };

    beforeEach(() => {
      ssmMock.reset();
      ssmMock.on(SendCommandCommand).resolves({ Command: { CommandId: 'cmd-1' } });
    });

    it('sends nothing when the setting is off', async () => {
      vi.mocked(getInstances).mockResolvedValue([instance]);
      await handle(spotEvent, config);
      expect(ssmMock).not.toHaveReceivedCommand(SendCommandCommand);
    });

    it('sends the command before deregistering', async () => {
      vi.mocked(getInstances).mockResolvedValue([instance]);
      const order: string[] = [];
      ssmMock.on(SendCommandCommand).callsFake(async () => {
        order.push('ssm');
        return { Command: { CommandId: 'cmd-1' } };
      });
      vi.mocked(deregisterRunner).mockImplementation(async () => {
        order.push('deregister');
      });

      await handle(spotEvent, stopConfig);

      expect(ssmMock).toHaveReceivedCommandWith(SendCommandCommand, {
        InstanceIds: ['i-abcd1111'],
        DocumentName: 'AWS-RunShellScript',
        Parameters: {
          commands: expect.arrayContaining(['pkill -INT -x Runner.Listener || true']),
        },
      });
      expect(order).toEqual(['ssm', 'deregister']);
    });

    it('still deregisters when SSM fails', async () => {
      vi.mocked(getInstances).mockResolvedValue([instance]);
      ssmMock.on(SendCommandCommand).rejects(new Error('boom'));

      await handle(spotEvent, stopConfig);

      expect(deregisterRunner).toHaveBeenCalledWith(instance, stopConfig);
    });

    it('does not send for state-change events', async () => {
      vi.mocked(getInstances).mockResolvedValue([instance]);
      await handle(stateChangeEvent, stopConfig);
      expect(ssmMock).not.toHaveReceivedCommand(SendCommandCommand);
      expect(deregisterRunner).toHaveBeenCalled();
    });
  });
});
